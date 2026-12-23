"""
Content Studio voice engine: Chatterbox Multilingual (MLX port, chatterbox-mlx) behind a tiny HTTP API.

Started and stopped by the studio (src/lib/voice/engine.ts) with the engine's own Python:
    <venv>/bin/python server.py --port 8189 --data-dir <DATA_DIR>
It listens on 127.0.0.1 only, answers only requests whose Host is a loopback name, and reads a voice
reference only from inside --data-dir.

GET  /health -> {"ready": bool, "loading": bool, "error": str|null, "engine": "chatterbox-mlx"}
POST /tts    {"text", "language", "reference"?, "exaggeration"?, "cfgWeight"?, "watermark"?} -> audio/wav (16-bit mono)
"""

import argparse
import io
import json
import os
import sys
import threading
import time
import traceback
import wave
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

MAX_TEXT = 2000
LOOPBACK_HOSTS = {"127.0.0.1", "localhost", "[::1]"}

state = {"model": None, "loading": True, "error": None, "languages": set()}
generate_lock = threading.Lock()  # one generation at a time: the model is not thread-safe


def log(msg):
    print(f"[voice-engine] {time.strftime('%H:%M:%S')} {msg}", flush=True)


def load_model():
    try:
        t = time.time()
        from chatterbox.mtl_tts_mlx import ChatterboxMultilingualTTSMLX

        model = ChatterboxMultilingualTTSMLX.from_pretrained(device="mps")
        try:
            state["languages"] = set(ChatterboxMultilingualTTSMLX.get_supported_languages().keys())
        except Exception:
            state["languages"] = {"en", "es"}
        log(f"model loaded in {time.time() - t:.1f}s; warming up")
        model.generate("Ready.", language_id="en", show_progress=False)  # the first call is slow; pay it now
        state["model"] = model
        log(f"ready in {time.time() - t:.1f}s")
    except Exception as e:  # reported by /health; the studio shows it
        state["error"] = f"{type(e).__name__}: {e}"
        traceback.print_exc()
    finally:
        state["loading"] = False


def to_wav(tensor, sr):
    import numpy as np

    samples = tensor.detach().cpu().numpy().reshape(-1)
    pcm = (np.clip(samples, -1.0, 1.0) * 32767.0).astype("<i2")
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(sr)
        w.writeframes(pcm.tobytes())
    return buf.getvalue(), len(pcm) / sr


class Handler(BaseHTTPRequestHandler):
    server_version = "StudioVoice/1"
    data_dir = ""

    def log_message(self, fmt, *args):  # quiet: no request bodies in the log
        pass

    def send_json(self, status, body):
        data = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def host_ok(self):
        host = self.headers.get("Host") or ""
        name = host.split("]")[0] + "]" if host.startswith("[") else host.split(":")[0]
        return name in LOOPBACK_HOSTS

    def do_GET(self):
        if not self.host_ok():
            return self.send_json(403, {"error": "loopback only"})
        if self.path == "/health":
            return self.send_json(200, {"ready": state["model"] is not None, "loading": state["loading"], "error": state["error"], "engine": "chatterbox-mlx"})
        self.send_json(404, {"error": "not found"})

    def do_POST(self):
        if not self.host_ok():
            return self.send_json(403, {"error": "loopback only"})
        if self.path != "/tts":
            return self.send_json(404, {"error": "not found"})
        # a JSON content type makes any web page's request need a preflight, which this server never answers
        if (self.headers.get("Content-Type") or "").split(";")[0].strip().lower() != "application/json":
            return self.send_json(415, {"error": "send application/json"})
        try:
            length = int(self.headers.get("Content-Length") or 0)
            if length <= 0 or length > 64 * 1024:
                return self.send_json(400, {"error": "body missing or too large"})
            body = json.loads(self.rfile.read(length))
            text = str(body.get("text") or "").strip()
            language = str(body.get("language") or "en")
            if not text or len(text) > MAX_TEXT:
                return self.send_json(400, {"error": f"text must be 1 to {MAX_TEXT} characters"})
            if state["languages"] and language not in state["languages"]:
                return self.send_json(400, {"error": f"language {language} is not supported"})
            reference = body.get("reference")
            if reference:
                real = os.path.realpath(str(reference))
                root = os.path.realpath(self.data_dir)
                if not real.startswith(root + os.sep) or not os.path.isfile(real):
                    return self.send_json(400, {"error": "reference must be a file inside the studio data folder"})
                reference = real
            exaggeration = min(1.0, max(0.0, float(body.get("exaggeration", 0.5))))
            cfg_weight = min(1.0, max(0.0, float(body.get("cfgWeight", 0.5))))
            watermark = bool(body.get("watermark", True))
        except (ValueError, TypeError, json.JSONDecodeError) as e:
            return self.send_json(400, {"error": f"bad request: {e}"})

        model = state["model"]
        if model is None:
            return self.send_json(503, {"error": state["error"] or "the voice model is still loading"})
        try:
            t = time.time()
            with generate_lock:
                wav = model.generate(
                    text, language_id=language, audio_prompt_path=reference,
                    exaggeration=exaggeration, cfg_weight=cfg_weight, watermark=watermark, show_progress=False,
                )
            data, seconds = to_wav(wav, model.sr)
            log(f"tts {language} {len(text)} chars -> {seconds:.1f}s audio in {time.time() - t:.1f}s")
        except Exception as e:
            traceback.print_exc()
            return self.send_json(500, {"error": f"{type(e).__name__}: {e}"})
        self.send_response(200)
        self.send_header("Content-Type", "audio/wav")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("X-Duration", f"{seconds:.3f}")
        self.end_headers()
        self.wfile.write(data)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=8189)
    ap.add_argument("--data-dir", required=True)
    args = ap.parse_args()
    Handler.data_dir = args.data_dir
    threading.Thread(target=load_model, daemon=True).start()
    server = ThreadingHTTPServer(("127.0.0.1", args.port), Handler)
    log(f"listening on 127.0.0.1:{args.port}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    return 0


if __name__ == "__main__":
    sys.exit(main())

# CHANGE LOG
# Changed by : Claude
# Date       : 2026-12-23
# Reason     : Phase 4a voice engine: Joel's cloned voice through chatterbox-mlx (chosen after the T1 trial).
# Impact     : New file, run only by the studio's launcher in its own Python 3.11 venv.
#              Review F54: /tts accepts only application/json, so no web page can post to it without a preflight.
