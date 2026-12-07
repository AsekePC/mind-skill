# Retrieval comparison

This benchmark asks a coding agent's memory layer to find one CPython module among 152 documented modules. The 36 fixed English queries cover 12 modules. Each module has an exact identifier, a lexical query and a paraphrase. The expected answer is specified in `fixture.py`. All four systems receive the same module names, source names and document bodies.

## Reproduce

For the published corpus, use CPython 3.12.16 with its standard library source installed. The reference run used Linux and Node 24.22.3. Run from the Mind-Skill repository root. The default-only experiment has no third-party Python or Node dependencies.

```sh
python3.12 -B benchmarks/recall/compare.py --mind .
```

For the four-way comparison, create a disposable directory for the comparator, baseline, model and Python packages. The following POSIX example uses an already installed Python 3.12 interpreter. It downloads the upstream source, Python dependencies and the verified Chroma MiniLM model. Subsequent runs can use these files offline.

```sh
bench_dir="$(mktemp -d)"
git clone https://github.com/raydocs/CloudMem.git "$bench_dir/CloudMem"
git -C "$bench_dir/CloudMem" checkout --detach c1201e25a3073a8c6ead372b8ddef1a265d86012
git worktree add --detach "$bench_dir/mind-baseline" 99eaa85036654816a83747f85e79426eca0fcfdc
python3.12 -m venv "$bench_dir/venv"
"$bench_dir/venv/bin/python" -m pip install "$bench_dir/CloudMem" \
  chromadb==0.6.3 numpy==2.3.5 onnxruntime==1.32.0 tokenizers==0.23.3 pyyaml==6.0.3

mkdir -p "$bench_dir/model"
curl --fail --location --output "$bench_dir/model/onnx.tar.gz" \
  https://chroma-onnx-models.s3.amazonaws.com/all-MiniLM-L6-v2/onnx.tar.gz
(cd "$bench_dir/model" && \
  echo '913d7300ceae3b2dbc2c50d1de4baacab4be7b9380491c27fab7418616a16ec3  onnx.tar.gz' | sha256sum --check - && \
  tar -xzf onnx.tar.gz)

MIND_SEMANTIC_PYTHON="$bench_dir/venv/bin/python" \
MIND_SEMANTIC_MODEL="$bench_dir/model/onnx" \
"$bench_dir/venv/bin/python" -B benchmarks/recall/compare.py \
  --mind "$bench_dir/mind-baseline" --mind . --hybrid . --cloudmem \
  --model-cache "$bench_dir/model" --output "$bench_dir/results.json"
```

The runner prints the corpus fingerprint and each result. The output JSON also records every ranked list and request duration. Check the SHA-256 before comparing results. Differences in the installed Python standard library can change the corpus. The reference fingerprint is `0c7fbd34a8d9d27c8557861ffa9314b8d598152ce222ea5473e6f279f17ef2df`.

## What each number measures

- The runner creates a new project and memory database for each arm. It records one source-backed Mind fact per module via `mind_remember`, or one CloudMem drawer through its project ingestion function. Each engine uses its stock retrieval implementation. Mind hybrid and CloudMem use the same pretrained all-MiniLM-L6-v2 model. Each engine keeps its own ranking, index, thread configuration and response format.
- Every search uses the product's native stdio MCP interface from a separate client process. Each query asks for five results. The default and hybrid Mind arms return lightweight result descriptors. CloudMem returns the original text with metadata. Timings include those interface and serialization costs.
- Accuracy uses the first pass only. Top-1, top-3 and top-5 count the queries whose designated module appears in the first one, three or five results. Mean reciprocal rank (MRR@5) averages the reciprocal rank of the expected module, assigning zero if it is outside the five results.
- Ingestion includes the steps used to populate an empty memory store. CloudMem computes document embeddings during ingestion. Mind hybrid builds its document-embedding cache lazily, so that cost appears in the first response. First response includes process launch, protocol initialization and the first real search. The restart repeats that search in another new process after the first server exits. Each startup figure is one observation with a warm filesystem and locally available model.
- Warm latency uses two additional passes in the same server process, 72 requests for the English experiment or 48 for the cross-language experiment. p50 is the median, and p95 uses nearest rank. Values depend on the machine, current load, native libraries and installed runtimes. Model downloads, package installation and agent generation are outside the measurements.

## Reference result

| Engine | Identifiers first / 12 | Lexical first / 12 | Paraphrases first / 12 | Top-1 / 36 | Top-3 / 36 | Top-5 / 36 | MRR@5 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Mind-Skill at `99eaa85` | 10 | 11 | 2 | 23 | 27 | 28 | 0.692 |
| Mind-Skill default | 12 | 9 | 3 | 24 | 28 | 30 | 0.731 |
| Mind-Skill hybrid | 12 | 12 | 6 | 30 | 32 | 33 | 0.867 |
| CloudMem at `c1201e2` | 12 | 10 | 5 | 27 | 30 | 30 | 0.792 |

All timings below are milliseconds from one sequential four-arm run.

| Engine | Populate empty store | First response | First after restart | Warm p50 | Warm p95 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Mind-Skill at `99eaa85` | 480 | 96 | 222 | 1.45 | 2.22 |
| Mind-Skill default | 708 | 118 | 102 | 0.36 | 1.04 |
| Mind-Skill hybrid | 379 | 5,970 | 977 | 5.22 | 10.61 |
| CloudMem at `c1201e2` | 13,291 | 2,526 | 1,668 | 92.31 | 228.52 |

The two current Mind modes use the same ingestion path. Their different population timings illustrate variation between runs. Compare cold launches with the location of document indexing in mind.

This small, single-domain fixture measures English module retrieval. Three more first-place hits on these questions are evidence for this workload. Agent task completion, months-long retention, remote synchronization and resistance to poisoned inputs require separate evaluations.

## Russian and Kazakh questions against English records

Run the comparison above with `--cross-language` to use the 24 questions in `cross_language.json`. Each of the same 12 target modules has one Russian question and one Kazakh question. All 152 stored records are in English. The questions were fixed before any search, contain no Latin-script identifiers and have not been independently reviewed by native speakers. The query file's SHA-256 is `825292f6fc830e441351d479c0e627df4db4b00e2ad6794dfe6da8723b96d641`.

| Engine | Russian top-1 / 12 | Russian top-5 / 12 | Kazakh top-1 / 12 | Kazakh top-5 / 12 | Combined MRR@5 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Mind-Skill default | 0 | 0 | 0 | 0 | 0.000 |
| Mind-Skill hybrid, all-MiniLM-L6-v2 | 0 | 0 | 0 | 1 | 0.021 |
| CloudMem at `c1201e2`, all-MiniLM-L6-v2 | 0 | 0 | 0 | 1 | 0.021 |
| Mind-Skill hybrid, multilingual-e5-small (8-bit ONNX) | 4 | 8 | 4 | 6 | 0.428 |

Mind default returned an empty list on all 24 questions. Both MiniLM runs placed `gettext` second for the Kazakh question about looking up a translated message. Every other designated module fell outside their first five results. Mixed-language prompts containing code identifiers and retrieval from Russian- or Kazakh-language records remain unmeasured.

The optional E5 profile retrieved the target in its first five results for 14/24 questions. It ranked `difflib`, `gettext` and `heapq` first in both languages. On the original English fixture, E5 scored 27/36 at top-1, 31/36 at top-3 and 31/36 at top-5 (MRR@5 0.806). Its first-place hits included 12 identifiers, 11 lexical queries and four paraphrases. Mind with MiniLM ranked three more English answers first.

To reproduce the E5 results, set `MIND_SEMANTIC_PYTHON`, `MIND_SEMANTIC_MODEL` and `MIND_SEMANTIC_PROFILE` as shown in the [pinned model setup](../../skills/mind-skill/references/semantic.md#prepare-the-host-once). Run both query sets from the repository root.

```sh
"$MIND_SEMANTIC_PYTHON" -B benchmarks/recall/compare.py --hybrid . --cross-language --output "$bench_dir/e5-cross.json"
"$MIND_SEMANTIC_PYTHON" -B benchmarks/recall/compare.py --hybrid . --output "$bench_dir/e5-english.json"
```
