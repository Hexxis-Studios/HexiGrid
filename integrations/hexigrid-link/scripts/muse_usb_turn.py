"""Use the owner's installed Meta ESP32 Gadget SDK for one USB text turn."""

import importlib.util
import json
from pathlib import Path
import sys


def load_sdk(root):
    sdk_script = Path(root) / "esp32" / "tools" / "muse" / "chat.py"
    sys.path.insert(0, str(sdk_script.parent))
    spec = importlib.util.spec_from_file_location("meta_muse_usb_chat", sdk_script)
    sdk = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(sdk)
    return sdk


def main():
    root, port, operation = sys.argv[1:]
    sdk = load_sdk(root)
    if port not in sdk.find_ports():
        raise ValueError("Select a supported Muse USB board.")

    class SingleSendBoard(sdk.Board):
        def _send(self, text):
            if not super()._send(text):
                self.cancel()
                raise sdk.BoardError("Delivery may have started before the board's acknowledgment was lost.")
            return True

    with SingleSendBoard(port) as board:
        if not board.status():
            raise ValueError("The board did not respond to the Muse status check.")
        if operation == "check":
            return {"ready": True}
        if operation != "send":
            raise ValueError("Unsupported USB operation.")
        text = sys.stdin.buffer.read(200001)
        if not text or len(text) > 200000:
            raise ValueError("Invalid room transcript length.")
        reply = board.chat(text.decode("utf-8"))
        if not reply.complete or not reply.intact():
            raise ValueError("The board did not return an intact final reply.")
        return {"reply": reply.text}


if __name__ == "__main__":
    try:
        print(json.dumps(main()))
    except Exception:
        # SDK exceptions can contain board logs. Keep them out of Link output.
        sys.exit(1)
