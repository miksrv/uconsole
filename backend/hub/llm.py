"""Proxy to the local Ollama server (localhost:11434), with streaming chat."""

import json
import queue
import threading
import urllib.error
import urllib.request
from collections.abc import Iterator

OLLAMA = 'http://127.0.0.1:11434'
# While the model reads the conversation it says nothing (about 11 tokens/s on the CM4: 700 tokens of
# history = a minute of silence), and a client cut the idle request at exactly 60 s. A heartbeat line
# keeps it alive; clients skip lines they do not know.
HEARTBEAT_S = 10
# Older turns beyond this many characters are not sent: Russian with Markdown is ~2.3 characters a
# token for gemma3, so 3000 characters took 2 minutes before the first word (1500: about one), and a
# 1B model makes little use of a long context anyway.
HISTORY_CHARS = 1500

SYSTEM_PROMPT = (
    'You are an offline assistant on a pocket Linux computer used for field work and emergencies. '
    'Answer briefly and practically, step by step when it helps. Say when you are unsure; '
    'for medical or safety-critical questions, give the safe general steps and say what a '
    'professional should check. Reply in the language of the question.'
)
# gemma3:1b answers Russian questions in English when the system prompt is English, even with an
# "answer in Russian" rule (tested 2026-12-14 with a question naming "Bay Area"): a Russian system
# prompt kept every answer in Russian
SYSTEM_PROMPT_RU = (
    'Ты офлайн-помощник на карманном Linux-компьютере для работы в поле и в чрезвычайных ситуациях. '
    'Отвечай кратко и практично, по шагам, когда это помогает. Говори, если не уверен; '
    'в вопросах медицины и безопасности давай безопасные общие шаги и говори, что должен проверить '
    'специалист. Отвечай только на русском языке.'
)


def _cyrillic(text: str) -> bool:
    return any('\u0400' <= c <= '\u04ff' for c in text)


class LlmError(RuntimeError):
    pass


def _get(path: str) -> dict:
    try:
        with urllib.request.urlopen(OLLAMA + path, timeout=5) as response:
            return json.load(response)
    except (urllib.error.URLError, OSError) as e:
        raise LlmError(f'Ollama is not reachable: {e}')


def models() -> list[dict]:
    return [
        {'name': m['name'], 'size': m.get('size'), 'parameters': m.get('details', {}).get('parameter_size')}
        for m in _get('/api/tags').get('models', [])
    ]


def trim_history(messages: list[dict]) -> list[dict]:
    """The last question plus the newest earlier turns within HISTORY_CHARS. Empty turns (an answer
    cut short) are dropped and turns of one role in a row are joined, so the roles alternate; the
    oldest turn kept may be cut to its end."""
    joined: list[dict] = []
    for m in messages:
        content = m.get('content', '').strip()
        if not content:
            continue
        if joined and joined[-1]['role'] == m['role']:
            joined[-1] = {**joined[-1], 'content': joined[-1]['content'] + '\n\n' + content}
        else:
            joined.append({'role': m['role'], 'content': content})
    if not joined:
        return []
    kept, room = [joined[-1]], HISTORY_CHARS
    for m in reversed(joined[:-1]):
        if len(m['content']) <= room:
            kept.insert(0, m)
            room -= len(m['content'])
            continue
        if room > 200:
            kept.insert(0, {**m, 'content': '…' + m['content'][-room:]})
        break
    return kept


def chat_stream(model: str, messages: list[dict]) -> Iterator[bytes]:
    """Yields NDJSON lines: {"token": "..."} while generating, {"wait": true} every HEARTBEAT_S while
    nothing comes, then {"done": true, "stats": {...}}."""
    messages = trim_history(messages)
    last = next((m['content'] for m in reversed(messages) if m.get('role') == 'user'), '')
    system = SYSTEM_PROMPT_RU if _cyrillic(last) else SYSTEM_PROMPT
    body = json.dumps({
        'model': model,
        'messages': [{'role': 'system', 'content': system}, *messages],
        'stream': True,
    }).encode()
    request = urllib.request.Request(OLLAMA + '/api/chat', data=body,
                                     headers={'Content-Type': 'application/json'})
    # Ollama answers (even its headers) only after reading the prompt: open and read in a thread
    lines: queue.Queue = queue.Queue()
    opened: dict = {}
    stop = threading.Event()

    def read() -> None:
        try:
            with urllib.request.urlopen(request, timeout=600) as response:
                opened['response'] = response
                for line in response:
                    if stop.is_set():  # the client left before the first word: leaving closes the socket
                        return
                    lines.put(line)
        except urllib.error.HTTPError as e:
            # Ollama answered and refused (the model is gone, a bad request): its own words, not "not reachable"
            try:
                said = json.loads(e.read()).get('error')
            except (OSError, ValueError, AttributeError):
                said = None
            lines.put(RuntimeError(said or f'HTTP {e.code}'))
        except (urllib.error.URLError, OSError, ValueError) as e:  # ValueError: closed under us
            lines.put(e)
        lines.put(None)

    threading.Thread(target=read, daemon=True, name='ollama-stream').start()
    try:
        while True:
            try:
                line = lines.get(timeout=HEARTBEAT_S)
            except queue.Empty:
                yield b'{"wait": true}\n'
                continue
            if line is None:
                return
            if isinstance(line, Exception):
                said = f'Ollama: {line}' if isinstance(line, RuntimeError) else f'Ollama is not reachable: {line}'
                yield json.dumps({'error': said}).encode() + b'\n'
                return
            if not line.strip():
                continue
            chunk = json.loads(line)
            if 'error' in chunk:
                yield json.dumps({'error': chunk['error']}).encode() + b'\n'
                return
            token = chunk.get('message', {}).get('content', '')
            if token:
                yield json.dumps({'token': token}).encode() + b'\n'
            if chunk.get('done'):
                eval_count, eval_ns = chunk.get('eval_count', 0), chunk.get('eval_duration', 0)
                stats = {
                    'tokens': eval_count,
                    'tokensPerSecond': round(eval_count / (eval_ns / 1e9), 1) if eval_ns else None,
                    'seconds': round(chunk.get('total_duration', 0) / 1e9, 1),
                }
                yield json.dumps({'done': True, 'stats': stats}).encode() + b'\n'
    finally:
        # the client went away (or we are done): closing the connection makes Ollama stop generating
        stop.set()
        if 'response' in opened:
            opened['response'].close()
