"""Write a caption beside every picture in a LoRA project folder, using a local vision model in Ollama.

Started by the LoRA Maker (features/prism/server/lora/jobs.ts) with AI Toolkit's Python (it has Pillow):
    python ollama_caption.py <folder> <1 to redo existing captions, 0 to keep them> <ollama model>

Each <name>.png gets a <name>.txt beside it. It says what is IN the picture and leaves the art style
out, so the trigger word is what the style gets attached to. Talks only to Ollama on this PC.
The progress lines ("Captioning files: 40%|##| 4/10") are what the page reads.
"""
import base64, io, json, os, sys, urllib.request

from PIL import Image

FOLDER, RECAPTION, MODEL = sys.argv[1], sys.argv[2] == "1", sys.argv[3]
OLLAMA = "http://127.0.0.1:11434"
ASK = (
    "Describe this picture in one or two plain sentences for an image caption: what the subject is, "
    "what it looks like, what it wears or holds, its pose, and the setting. Say what is in the picture, "
    "not how it is drawn: do not mention the art style, the medium, the paint or the paper. "
    "Do not start with 'The image shows'. Output only the description."
)
EXTS = (".png", ".jpg", ".jpeg", ".webp")


def ask(payload):
    req = urllib.request.Request(OLLAMA + "/api/chat", data=json.dumps(payload).encode(), headers={"Content-Type": "application/json"})
    return json.loads(urllib.request.urlopen(req, timeout=300).read())


def describe(path):
    image = Image.open(path).convert("RGB")
    image.thumbnail((896, 896))
    buf = io.BytesIO()
    image.save(buf, "JPEG", quality=90)
    reply = ask({
        "model": MODEL, "stream": False, "think": False,
        "messages": [{"role": "user", "content": ASK, "images": [base64.b64encode(buf.getvalue()).decode()]}],
        "options": {"temperature": 0.2, "num_predict": 160},
    })
    return " ".join(reply["message"]["content"].split())


def has_caption(name):
    txt = os.path.join(FOLDER, os.path.splitext(name)[0] + ".txt")
    return os.path.exists(txt) and open(txt, encoding="utf-8").read().strip() != ""


pictures = sorted(f for f in os.listdir(FOLDER) if f.lower().endswith(EXTS) and not f.startswith("."))
todo = [f for f in pictures if RECAPTION or not has_caption(f)]
print(f"Found {len(pictures)} files. {len(todo)} need captioning.", flush=True)
failed = 0
for n, name in enumerate(todo, 1):
    try:
        text = describe(os.path.join(FOLDER, name))
        with open(os.path.join(FOLDER, os.path.splitext(name)[0] + ".txt"), "w", encoding="utf-8") as f:
            f.write(text)
    except Exception as err:  # keep going; that picture just stays uncaptioned
        failed += 1
        print(f"Error captioning {name}: {err}", flush=True)
    print(f"Captioning files: {100 * n // len(todo)}%|##| {n}/{len(todo)}", flush=True)
try:  # let go of the graphics card
    req = urllib.request.Request(OLLAMA + "/api/generate", data=json.dumps({"model": MODEL, "keep_alive": 0}).encode(), headers={"Content-Type": "application/json"})
    urllib.request.urlopen(req, timeout=30).read()
except Exception:
    pass
if todo and failed == len(todo):
    sys.exit(1)
print("Captioning complete", flush=True)