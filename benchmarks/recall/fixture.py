"""Build the pinned corpus from real, locally installed CPython module documentation."""
import ast
import pathlib
import sysconfig


def corpus():
    root = pathlib.Path(sysconfig.get_path("stdlib"))
    files = sorted(list(root.glob("*.py")) + list(root.glob("*/__init__.py")))
    rows = []
    for path in files:
        name = path.parent.name if path.name == "__init__.py" else path.stem
        if name.startswith("_") or name in {"site-packages", "test", "tests"}:
            continue
        tree = ast.parse(path.read_bytes())
        description = ast.get_docstring(tree) or ""
        if not description:
            continue
        members = []
        for item in tree.body:
            if isinstance(item, (ast.FunctionDef, ast.ClassDef)) and not item.name.startswith("_"):
                docstring = ast.get_docstring(item) or ""
                members.append(f"{item.name}: {docstring.splitlines()[0][:96]}" if docstring else item.name)
        detail = description[:1000].strip()
        if members:
            detail += "\n" + "\n".join(members[:12])
        rows.append({"id": name, "title": name, "detail": detail})

    prompts = [
        ("argparse", "command-line parsing library", "process user supplied flags and print usage"),
        ("bisect", "bisection algorithms", "where should this item go in an already ordered sequence"),
        ("difflib", "get_close_matches word", "find the closest spelling from a list of alternatives"),
        ("fractions", "infinite-precision rational numbers", "keep one third exact as a numerator and denominator"),
        ("gettext", "internationalization localization", "load translated sentences from a language catalog"),
        ("heapq", "heap queue algorithm", "which item has the smallest priority without sorting everything"),
        ("ipaddress", "IPv4 IPv6 manipulation", "decide whether a host belongs to a subnet"),
        ("pickle", "portable serialized representations", "write a Python object to bytes and reconstruct it later"),
        ("tarfile", "tar format archives", "bundle a directory into a Unix tape archive"),
        ("tempfile", "temporary files", "create a scratch file with a name that will not collide"),
        ("timeit", "execution time of small code snippets", "compare how quickly two tiny expressions run"),
        ("traceback", "format Python stack traces", "show the chain of calls that led to an exception"),
    ]
    queries = []
    for name, lexical, paraphrase in prompts:
        for kind, query in (("identifier", name), ("lexical", lexical), ("paraphrase", paraphrase)):
            queries.append({"expected": name, "kind": kind, "query": query})
    names = {row["id"] for row in rows}
    if len(names) != len(rows) or any(row["expected"] not in names for row in queries):
        raise RuntimeError("This Python distribution lacks the required standard library corpus")
    return {"rows": rows, "queries": queries}
