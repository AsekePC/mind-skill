# Offline multilingual search

Use the optional `multilingual-e5-small` profile to search across languages when project facts and the user's question are in different languages. The local model encodes the question and each passage separately, including the English `query: ` and `passage: ` prefixes the model was trained with. The CLI and MCP caller supply ordinary text. [Model author's retrieval instructions](https://huggingface.co/intfloat/multilingual-e5-small)

## Prepare the host once

Use a dedicated local Python environment with `numpy`, `onnxruntime` and `tokenizers`. The release test used Python 3.12, NumPy 2.3.5, ONNX Runtime 1.32.0 and tokenizers 0.23.3 on CPU. Acquire the following two files during host setup. Save them in one directory using the local names shown and verify both SHA-256 digests. The files come from revision `761b726dd34fb83930e26aab4e9ac3899aa1fa78` of the Xenova ONNX conversion. [Pinned model repository](https://huggingface.co/Xenova/multilingual-e5-small/tree/761b726dd34fb83930e26aab4e9ac3899aa1fa78)

| Local filename | Bytes | SHA-256 | Pinned download |
|---|---:|---|---|
| `model.onnx` | 118,308,185 | `f80102d3f2a1229f387d3c81909990d8945513e347b0eab049f7de3c6f98c193` | [Quantized ONNX weights](https://huggingface.co/Xenova/multilingual-e5-small/resolve/761b726dd34fb83930e26aab4e9ac3899aa1fa78/onnx/model_quantized.onnx) |
| `tokenizer.json` | 17,082,730 | `0b44a9d7b51c3c62626640cda0e2c2f70fdacdc25bbbd68038369d14ebdf4c39` | [Tokenizer](https://huggingface.co/Xenova/multilingual-e5-small/resolve/761b726dd34fb83930e26aab4e9ac3899aa1fa78/tokenizer.json) |

## Run a query

Set these variables in the host that launches the CLI or MCP server. Replace the example absolute paths with the local interpreter and model directory. The sample uses a POSIX shell.

```sh
export MIND_SEMANTIC_PYTHON=/absolute/path/to/venv/bin/python
export MIND_SEMANTIC_MODEL=/absolute/path/to/multilingual-e5-small
export MIND_SEMANTIC_PROFILE=multilingual-e5-small
mind-skill search 'Как восстановить базу из резервной копии?' --semantic
mind-skill search 'Дерекқорды сақтық көшірмеден қалай қалпына келтіремін?' --semantic
```

For MCP call `mind_search` with `{"query":"Дерекқорды қалай қалпына келтіремін?", "semantic":true}`. Only an explicit semantic search starts inference. Model files stay on the host. The first query builds document embeddings. Future queries reuse the local cache at `.mind/semantic-cache-e5.sqlite`. The English MiniLM profile keeps its own cache.

The encoder indexes each title and up to the first 8,192 characters of its detail within a 512-token input window. It applies attention-mask mean pooling and L2 normalization to the 384-dimensional vectors. Lexical retrieval also searches the full stored detail, identifiers and source paths. Results contain fact IDs for checking the original evidence.

## Verify the local installation

Set `MIND_TEST_E5_MODEL` to the E5 directory and `MIND_SEMANTIC_PYTHON` to the prepared Python interpreter, then run `node --test test/semantic.test.cjs` from the source checkout. The multilingual case issues a Russian and a Kazakh CLI query against English facts in a temporary project. To run both encoder tests together, set `MIND_SEMANTIC_MODEL` to the MiniLM directory and leave `MIND_SEMANTIC_PROFILE` unset. Inference makes no runtime download or remote model request.
