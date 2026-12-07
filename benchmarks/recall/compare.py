"""Measure retrieval through native MCP servers using one fixed five-result query set."""
import argparse
import asyncio
from contextlib import asynccontextmanager
import hashlib
import json
import math
import os
from pathlib import Path
import platform
import statistics
import subprocess
import sys
import tempfile
from time import perf_counter

from fixture import corpus


def cloud_command(model_cache):
    if not model_cache:
        return [sys.executable, "-m", "cloudmem.mcp_server"]
    # The alternate cache is useful in offline environments. The server and
    # embedding function are otherwise identical to python -m cloudmem.mcp_server.
    start = (
        "import sys; from pathlib import Path; "
        "from chromadb.utils.embedding_functions.onnx_mini_lm_l6_v2 import ONNXMiniLM_L6_V2 as Model; "
        "Model.DOWNLOAD_PATH=Path(sys.argv[1]); from cloudmem.mcp_server import main; main()"
    )
    return [sys.executable, "-c", start, str(model_cache.resolve())]


def index_cloud(fixture, palace, model_cache):
    from cloudmem.miner import add_drawer
    from cloudmem.storage import get_drawer_collection

    if model_cache:
        from chromadb.utils.embedding_functions.onnx_mini_lm_l6_v2 import ONNXMiniLM_L6_V2
        ONNXMiniLM_L6_V2.DOWNLOAD_PATH = model_cache.resolve()
    collection = get_drawer_collection(palace)
    for item in fixture["rows"]:
        content = item["title"] + "\n" + item["detail"]
        checksum = hashlib.sha256(content.encode()).hexdigest()
        source = item["id"] + ".txt"
        added = add_drawer(collection, "stdlib", "modules", content, source, 0, "fixture", checksum)
        if not added:
            raise RuntimeError("CloudMem failed to index " + source)
    if collection.count() != len(fixture["rows"]):
        raise RuntimeError("CloudMem corpus size mismatch")


@asynccontextmanager
async def client(command, environment):
    pipe = asyncio.subprocess.PIPE
    proc = await asyncio.create_subprocess_exec(*command, env=environment, stdin=pipe, stdout=pipe)
    next_id = 0

    async def call(method, params):
        nonlocal next_id
        next_id += 1
        request = {"jsonrpc": "2.0", "id": next_id, "method": method, "params": params}
        proc.stdin.write((json.dumps(request) + "\n").encode())
        await proc.stdin.drain()
        line = await asyncio.wait_for(proc.stdout.readline(), timeout=180)
        if not line:
            raise RuntimeError("MCP server exited before replying")
        response = json.loads(line)
        if response.get("id") != next_id or "error" in response:
            raise RuntimeError(f"MCP request {method} failed: {response}")
        return response["result"]

    async def tool(name, arguments):
        result = await call("tools/call", {"name": name, "arguments": arguments})
        message = result["content"][0]["text"]
        if result.get("isError"):
            raise RuntimeError(message)
        return json.loads(message)

    try:
        await call("initialize", {"protocolVersion": "2024-11-05", "capabilities": {},
                                  "clientInfo": {"name": "recall-benchmark", "version": "1"}})
        proc.stdin.write(b'{"jsonrpc":"2.0","method":"notifications/initialized"}\n')
        await proc.stdin.drain()
        yield tool
    finally:
        proc.stdin.close()
        try:
            await asyncio.wait_for(proc.wait(), timeout=10)
        except asyncio.TimeoutError:
            proc.kill()
            await proc.wait()


async def evaluate(command, environment, fixture, tool_name, arguments):
    cloud = tool_name == "cloudmem_search"
    runs = []

    async def search(tool, item):
        result = await tool(tool_name, {**arguments, "query": item["query"], "limit": 5})
        if cloud:
            if "error" in result:
                raise RuntimeError(result["error"])
            return [Path(hit["source_name"]).stem for hit in result["results"]]
        return [hit["id"] for hit in result]

    started = perf_counter()
    async with client(command, environment) as tool:
        for pass_index in range(3):
            for item in fixture["queries"]:
                before = perf_counter()
                hits = await search(tool, item)
                after = perf_counter()
                if not runs:
                    first_ms = 1000 * (after - started)
                runs.append({**item, "pass": pass_index, "hits": hits, "ms": 1000 * (after - before)})
    started = perf_counter()
    async with client(command, environment) as tool:
        await search(tool, fixture["queries"][0])
        reopened_ms = 1000 * (perf_counter() - started)
    return {"metrics": summarize(runs), "first_ms": round(first_ms, 2),
            "reopened_first_ms": round(reopened_ms, 2), "runs": runs}


def summarize(runs):
    stats = {}
    first_pass = [r for r in runs if r["pass"] == 0]
    kinds = list(dict.fromkeys(r["kind"] for r in first_pass))
    for kind in [*kinds, "all"]:
        rows = first_pass if kind == "all" else [r for r in first_pass if r["kind"] == kind]
        ranks = [1 + r["hits"].index(r["expected"]) if r["expected"] in r["hits"] else 0 for r in rows]
        stats[kind] = {"queries": len(rows), "top1": ranks.count(1),
                       "top3": sum(0 < r <= 3 for r in ranks), "top5": sum(bool(r) for r in ranks),
                       "mrr_at_5": round(sum(1 / r for r in ranks if r) / len(rows), 3)}
    warm = sorted(r["ms"] for r in runs if r["pass"] > 0)
    stats["warm_ms"] = {"queries": len(warm), "p50": round(statistics.median(warm), 3),
                        "p95": round(warm[math.ceil(0.95 * len(warm)) - 1], 3)}
    return stats


async def benchmark(args, scratch):
    fixture = corpus()
    digest = hashlib.sha256(json.dumps(fixture, ensure_ascii=False).encode()).hexdigest()
    report = {"python": platform.python_version(), "records": len(fixture["rows"]),
              "fixture_sha256": digest, "engines": []}
    if args.cross_language:
        query_bytes = Path(__file__).with_name("cross_language.json").read_bytes()
        pairs = json.loads(query_bytes)
        expected = [item["expected"] for item in fixture["queries"] if item["kind"] == "paraphrase"]
        if [pair["expected"] for pair in pairs] != expected:
            raise ValueError("Cross-language queries must cover each original paraphrase target in order")
        fixture["queries"] = [{"expected": pair["expected"], "kind": lang, "query": pair[lang]}
                              for lang in ("ru", "kk") for pair in pairs]
        report["cross_language_queries_sha256"] = hashlib.sha256(query_bytes).hexdigest()
    print(json.dumps(report), flush=True)

    def record(name, result):
        print(json.dumps({"name": name, **{k: v for k, v in result.items() if k != "runs"}}), flush=True)
        report["engines"].append({"name": name, **result})

    arms = [(checkout, False) for checkout in args.mind] + [(checkout, True) for checkout in args.hybrid]
    for index, (checkout, hybrid) in enumerate(arms):
        project = scratch / f"mind-{index}"
        project.mkdir()
        entry = str(checkout.resolve() / "bin/mind.cjs")
        before = perf_counter()
        subprocess.run(["node", entry, "init", "--root", str(project)], check=True, stdout=subprocess.DEVNULL)
        command = ["node", entry, "mcp", "--root", str(project)]
        async with client(command, os.environ) as tool:
            for row in fixture["rows"]:
                source = row["id"] + ".txt"
                (project / source).write_text(row["detail"], encoding="utf-8")
                await tool("mind_remember", {**row, "category": "architecture", "sources": [source]})
        ingest_ms = round(1000 * (perf_counter() - before), 2)
        options = {"semantic": True} if hybrid else {}
        result = await evaluate(command, os.environ, fixture, "mind_search", options)
        result["ingest_ms"] = ingest_ms
        if hybrid and os.environ.get("MIND_SEMANTIC_PROFILE"):
            result["semantic_profile"] = os.environ["MIND_SEMANTIC_PROFILE"]
        mode = "hybrid" if hybrid else "default"
        record(f"Mind-Skill {mode} {checkout}", result)

    if args.cloudmem:
        palace = scratch / "palace"
        os.environ["CLOUDMEM_HOME"] = str(scratch / "cloud-home")
        os.environ["CLOUDMEM_PALACE_PATH"] = str(palace)
        before = perf_counter()
        index_cloud(fixture, palace, args.model_cache)
        ingest_ms = round(1000 * (perf_counter() - before), 2)
        result = await evaluate(cloud_command(args.model_cache), os.environ, fixture, "cloudmem_search", {})
        result["ingest_ms"] = ingest_ms
        record("CloudMem", result)
    if args.output:
        args.output.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--mind", type=Path, action="append", default=[], help="Mind checkout (repeatable)")
    parser.add_argument("--hybrid", type=Path, action="append", default=[], help="Mind checkout with optional offline semantic search")
    parser.add_argument("--cloudmem", action="store_true", help="Include the installed CloudMem package")
    parser.add_argument("--cross-language", action="store_true",
                        help="Run the 24 Russian and Kazakh questions against the same English corpus")
    parser.add_argument("--model-cache", type=Path, help="Existing Chroma MiniLM directory, containing onnx/")
    parser.add_argument("--output", type=Path, help="Save per-query rankings and timings as JSON")
    args = parser.parse_args()
    if not args.mind and not args.hybrid and not args.cloudmem:
        parser.error("Choose --mind CHECKOUT, --hybrid CHECKOUT or --cloudmem")
    with tempfile.TemporaryDirectory(prefix="mind-recall-") as scratch:
        asyncio.run(benchmark(args, Path(scratch)))


if __name__ == "__main__":
    main()
