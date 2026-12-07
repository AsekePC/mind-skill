"""Offline MiniLM or multilingual E5 encoder for the bundled Node CLI."""
import hashlib
import json
import os
import sqlite3
import sys
from pathlib import Path

try:
    import numpy as np
    import onnxruntime as ort
    from tokenizers import Tokenizer
except ImportError:
    sys.exit("Semantic Python needs preinstalled numpy, onnxruntime and tokenizers")


class Encoder:
    def __init__(self, folder, profile):
        if profile == "multilingual-e5-small":
            max_length, pad_token, version = 512, "<pad>", b"mind-e5-mean-pool-512-asymmetric-v1"
            self.query_prefix, self.passage_prefix = "query: ", "passage: "
        elif profile == "all-MiniLM-L6-v2":
            max_length, pad_token, version = 256, "[PAD]", b"mind-minilm-mean-pool-256-v1"
            self.query_prefix, self.passage_prefix = "", ""
        else:
            raise ValueError("Unsupported encoder profile")
        model, tokens = folder / "model.onnx", folder / "tokenizer.json"
        identity = hashlib.sha256(version)
        for asset in (model, tokens):
            with asset.open("rb") as stream:
                for part in iter(lambda: stream.read(1024 * 1024), b""):
                    identity.update(part)
        self.model_id = identity.hexdigest()
        self.tokenizer = Tokenizer.from_file(str(tokens))
        pad_id = self.tokenizer.token_to_id(pad_token)
        if pad_id is None:
            raise ValueError("Tokenizer is incompatible with selected profile " + profile)
        self.tokenizer.enable_truncation(max_length=max_length)
        self.tokenizer.enable_padding(pad_id=pad_id, pad_token=pad_token)
        options = ort.SessionOptions()
        options.intra_op_num_threads = min(4, os.cpu_count() or 1)
        options.inter_op_num_threads = 1
        self.session = ort.InferenceSession(str(model), options, providers=["CPUExecutionProvider"])
        self.signature = None

    def encode(self, texts):
        batch = self.tokenizer.encode_batch(texts)
        feeds = {"input_ids": np.array([x.ids for x in batch], dtype=np.int64),
                 "attention_mask": np.array([x.attention_mask for x in batch], dtype=np.int64),
                 "token_type_ids": np.array([x.type_ids for x in batch], dtype=np.int64)}
        inputs = {item.name: feeds[item.name] for item in self.session.get_inputs()}
        hidden = self.session.run(None, inputs)[0]
        if hidden.ndim != 3 or hidden.shape[-1] != 384:
            raise ValueError("Expected token embeddings with dimension 384")
        mask = feeds["attention_mask"][..., None].astype(np.float32)
        pooled = (hidden * mask).sum(axis=1) / np.maximum(mask.sum(axis=1), 1)
        return (pooled / np.maximum(np.linalg.norm(pooled, axis=1, keepdims=True), 1e-12)).astype("<f4")

    def load(self, project, cache):
        stamp = os.stat(project)
        signature = (project, stamp.st_dev, stamp.st_ino, stamp.st_size, stamp.st_mtime_ns, stamp.st_ctime_ns)
        if signature == self.signature:
            return
        with open(project, encoding="utf-8-sig") as stream:
            facts = json.load(stream)["facts"]
        texts, keys = {}, []
        for fact in facts:
            text = self.passage_prefix + fact["title"] + ". " + fact["detail"][:8192]
            key = hashlib.sha256((self.model_id + text).encode("utf-8")).hexdigest()
            keys.append(key)
            texts[key] = text
        vectors = self.cached_vectors(cache, texts)
        self.matrix = np.stack([vectors[key] for key in keys]) if keys else np.empty((0, 384), np.float32)
        self.labels = [{key: fact[key] for key in ("id", "title", "category")} for fact in facts]
        self.signature = signature

    def cached_vectors(self, cache, texts):
        db = sqlite3.connect(cache, timeout=10)
        try:
            db.execute("PRAGMA trusted_schema=OFF")
            tables = {row[0] for row in db.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")}
            if tables and tables != {"mind_vectors"}:
                raise ValueError("Refusing to modify an unrelated semantic-cache database")
            db.execute("CREATE TABLE IF NOT EXISTS mind_vectors (key TEXT PRIMARY KEY, vector BLOB NOT NULL)")
            vectors = {}
            for key, blob in db.execute("SELECT key, vector FROM mind_vectors WHERE length(vector)=1536"):
                if key in texts and isinstance(blob, bytes):
                    value = np.frombuffer(blob, dtype="<f4")
                    if np.isfinite(value).all():
                        vectors[key] = value
            missing = [key for key in texts if key not in vectors]
            for start in range(0, len(missing), 16):
                group = missing[start:start + 16]
                vectors.update(zip(group, self.encode([texts[key] for key in group])))
            # Keep only vectors used by this corpus/model. Canonical facts live in project.json.
            db.execute("CREATE TEMP TABLE live (key TEXT PRIMARY KEY)")
            db.executemany("INSERT INTO live VALUES (?)", ((key,) for key in texts))
            db.executemany("INSERT OR REPLACE INTO mind_vectors VALUES (?,?)",
                           ((key, vectors[key].tobytes()) for key in missing))
            db.execute("DELETE FROM mind_vectors WHERE key NOT IN (SELECT key FROM live)")
            db.commit()
            return vectors
        finally:
            db.close()

    def search(self, request):
        self.load(request["project"], request["cache"])
        if not self.labels:
            return []
        scores = self.matrix @ self.encode([self.query_prefix + request["query"]])[0]
        top = np.argsort(-scores, kind="stable")[:20]
        return [dict(self.labels[i], score=float(scores[i])) for i in top]


def main():
    os.umask(0o077)
    encoder = Encoder(Path(sys.argv[1]), sys.argv[2])
    for line in sys.stdin:
        try:
            response = {"rows": encoder.search(json.loads(line))}
        except Exception as exc:
            response = {"error": "Offline semantic search failed: " + str(exc)}
        print(json.dumps(response, ensure_ascii=True, allow_nan=False), flush=True)


if __name__ == "__main__":
    main()
