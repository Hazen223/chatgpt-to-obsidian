#!/usr/bin/env python3
"""Receive Safari exports on loopback and write them into one configured Vault."""

import argparse
import base64
import binascii
import hmac
import json
import os
import plistlib
import re
import secrets
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import unicodedata
from datetime import datetime
from http.client import HTTPConnection, HTTPException
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, quote, urlencode
from uuid import UUID

HOST = "127.0.0.1"
PORT = 17361
MIB = 1024 * 1024
MAX_REQUEST = 40 * MIB
MAX_ASSET = 10 * MIB
MAX_ASSETS_TOTAL = 24 * MIB
LABEL = "local.chatgpt-to-obsidian.bridge"
DEFAULT_FOLDER = "ChatGPT"
SUPPORT = Path.home() / "Library" / "Application Support" / "ChatGPT to Obsidian"
CONFIG_FILE = SUPPORT / "config.json"
PLIST_FILE = Path.home() / "Library" / "LaunchAgents" / f"{LABEL}.plist"
ASSET_NAME = re.compile(r"(?:image|diagram)-\d{3}\.(png|jpg|gif|webp|avif|svg|bmp)")
WRITE_LOCK = threading.Lock()


class CaptureError(ValueError):
    """Return a readable capture error to Safari."""


def vault_path(value):
    vault = Path(value).expanduser().resolve(strict=True)
    if not vault.is_dir() or not (vault / ".obsidian").is_dir():
        raise ValueError("请选择包含 .obsidian 文件夹的 Vault 根目录。")
    return vault


def destination_path(vault, relative):
    message = "保存目录已失效。请重新选择 Vault 内的目录。"
    if not isinstance(relative, str) or len(relative) > 4096 or "\0" in relative:
        raise CaptureError(message)
    if not relative:
        return vault

    current = vault
    for part in relative.split("/"):
        if not part or part.startswith("."):
            raise CaptureError(message)
        current = current / part
        if current.is_symlink():
            raise CaptureError(message)
        if not current.is_dir():
            if relative == DEFAULT_FOLDER and not current.exists():
                return current
            raise CaptureError(message)
    return current


def list_folders(vault, relative):
    directory = destination_path(vault, relative)
    names = []
    if directory.is_dir():
        with os.scandir(directory) as entries:
            names = [entry.name for entry in entries
                     if not entry.name.startswith(".") and entry.is_dir(follow_symlinks=False)]
    default = vault / DEFAULT_FOLDER
    if not relative and not default.exists() and not default.is_symlink():
        names.append(DEFAULT_FOLDER)
    return sorted(names, key=str.casefold)


def file_title(value):
    without_controls = "".join(
        char for char in unicodedata.normalize("NFC", value)
        if not unicodedata.category(char).startswith("C")
    )
    safe = re.sub(r'[\\/:*?"<>|#\[\]^]', " ", without_controls)
    safe = " ".join(safe.split())
    safe = safe.encode("utf-8")[:112].decode("utf-8", "ignore").strip(" .")
    return safe or "ChatGPT 对话"


def check_capture(payload):
    if not isinstance(payload, dict):
        raise CaptureError("导出数据格式不正确。")
    try:
        capture_id = UUID(payload["id"])
        created = datetime.fromisoformat(payload["created"].replace("Z", "+00:00"))
        if capture_id.version != 4 or created.tzinfo is None:
            raise ValueError
        source_title = payload["title"]
        markdown = payload["markdown"]
        assets = payload["assets"]
        if not isinstance(source_title, str) or len(source_title) > 200:
            raise ValueError
        if not isinstance(markdown, str) or not markdown.strip():
            raise ValueError
        if len(markdown.encode("utf-8")) > 4 * MIB:
            raise CaptureError("这段对话的文字超过 4 MiB，无法保存。")
        if not isinstance(assets, list) or len(assets) > 96:
            raise ValueError
    except CaptureError:
        raise
    except (AttributeError, KeyError, TypeError, ValueError):
        raise CaptureError("导出数据格式不正确。") from None

    decoded = {}
    total = 0
    for asset in assets:
        if not isinstance(asset, dict):
            raise CaptureError("附件格式不正确。")
        name = asset.get("name")
        encoded = asset.get("base64")
        if not isinstance(name, str) or not ASSET_NAME.fullmatch(name) or name in decoded:
            raise CaptureError("附件名称无效。")
        if not isinstance(encoded, str) or len(encoded) > (MAX_ASSET + 2) // 3 * 4:
            raise CaptureError("附件超过单文件大小限制。")
        try:
            content = base64.b64decode(encoded, validate=True)
        except (ValueError, binascii.Error):
            raise CaptureError("附件编码无法读取。") from None
        if not content or len(content) > MAX_ASSET:
            raise CaptureError("附件大小无效。")
        total += len(content)
        if total > MAX_ASSETS_TOTAL:
            raise CaptureError("附件总量超过 24 MiB。")
        decoded[name] = content

    date = created.astimezone().date().isoformat()
    return capture_id.hex, date, file_title(source_title), markdown, decoded


def save_capture(vault, payload):
    capture_id, date, title, markdown, assets = check_capture(payload)

    with WRITE_LOCK:
        relative = payload.get("folder", DEFAULT_FOLDER)
        destination = destination_path(vault, relative)
        if relative == DEFAULT_FOLDER and not destination.is_dir():
            destination.mkdir(exist_ok=True)
            destination_path(vault, relative)
        folder = destination / f"{date} {title} ({capture_id[:12]})"
        note = folder / f"{title}.md"
        if folder.is_symlink():
            raise CaptureError("导出目录与现有链接冲突。")
        if folder.exists():
            if note.is_symlink() or not note.is_file():
                raise CaptureError("导出目录与现有文件冲突。")
        else:
            staging = Path(tempfile.mkdtemp(prefix=".capture-", dir=destination))
            try:
                (staging / note.name).write_text(markdown, encoding="utf-8")
                if assets:
                    attachments = staging / "assets"
                    attachments.mkdir()
                    for name, content in assets.items():
                        (attachments / name).write_bytes(content)
                staging.rename(folder)
            finally:
                if staging.exists():
                    shutil.rmtree(staging)

    return {"ok": True, "open_url": "obsidian://open?" + urlencode({"path": str(note)}, quote_via=quote)}


class RequestHandler(BaseHTTPRequestHandler):
    server_version = "ChatGPTToObsidian"
    sys_version = ""

    def setup(self):
        super().setup()
        self.connection.settimeout(15)

    def log_message(self, *_):
        pass

    def respond(self, status, payload=None):
        body = b"" if payload is None else json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Authorization, Content-Type")
        if self.headers.get("Access-Control-Request-Private-Network") == "true":
            self.send_header("Access-Control-Allow-Private-Network", "true")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        if body:
            try:
                self.wfile.write(body)
            except (BrokenPipeError, ConnectionResetError, TimeoutError):
                pass

    def error(self, code, message):
        self.respond(code, {"ok": False, "error": message})

    def require_token(self):
        if self.headers.get("Host") != f"{HOST}:{self.server.server_port}":
            self.error(400, "本地桥接地址无效。")
            return False
        expected = "Bearer " + self.server.token
        supplied = self.headers.get("Authorization", "")
        if not supplied.isascii() or not hmac.compare_digest(supplied, expected):
            self.error(401, "连接密钥无效。请重新粘贴安装脚本显示的密钥。")
            return False
        return True

    def do_OPTIONS(self):
        route = self.path.partition("?")[0]
        if self.headers.get("Host") != f"{HOST}:{self.server.server_port}" or route not in ("/health", "/capture", "/folders"):
            self.error(404, "接口不存在。")
            return
        self.respond(204)

    def do_GET(self):
        if not self.require_token():
            return
        route, _, query = self.path.partition("?")
        if self.path != "/health" and route != "/folders":
            self.error(404, "接口不存在。")
            return
        try:
            vault = vault_path(self.server.vault)
        except (OSError, ValueError):
            self.error(409, "Vault 当前无法访问。确认它仍位于安装时选择的位置。")
            return
        if route == "/health":
            self.respond(200, {"ok": True, "vault": vault.name})
            return
        relative = parse_qs(query, keep_blank_values=True).get("path", [""])[0]
        try:
            folders = list_folders(vault, relative)
        except CaptureError as error:
            self.respond(404, {"ok": False, "code": "invalid-folder", "error": str(error)})
        except OSError:
            self.error(409, "无法读取此目录。请检查 Vault 的文件访问权限。")
        else:
            self.respond(200, {"ok": True, "vault": vault.name, "folders": folders})

    def do_POST(self):
        if not self.require_token():
            return
        if self.path != "/capture":
            self.error(404, "接口不存在。")
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            length = 0
        if not 0 < length <= MAX_REQUEST:
            self.error(413, "导出内容超过请求上限或内容为空。")
            return
        if self.headers.get_content_type() != "application/json":
            self.error(415, "导出内容类型不正确。")
            return

        try:
            body = self.rfile.read(length)
            if len(body) != length:
                raise CaptureError("导出数据传输不完整。")
            payload = json.loads(body)
            result = save_capture(vault_path(self.server.vault), payload)
        except (json.JSONDecodeError, UnicodeError, RecursionError):
            self.error(400, "导出数据无法解析。")
        except CaptureError as error:
            self.error(400, str(error))
        except TimeoutError:
            self.error(408, "写入请求超时，请重试。")
        except (OSError, ValueError):
            self.error(409, "无法写入 Vault。请检查目录位置和 macOS 文件访问权限。")
        else:
            self.respond(200, result)


def new_server(vault, token, port=PORT):
    server = ThreadingHTTPServer((HOST, port), RequestHandler)
    server.vault = vault
    server.token = token
    return server


def read_config():
    settings = json.loads(CONFIG_FILE.read_text(encoding="utf-8"))
    token = settings["token"]
    if not isinstance(token, str) or not re.fullmatch("[a-f0-9]{64}", token):
        raise ValueError("本地连接密钥配置无效，请重新运行安装。")
    return settings


def private_write(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as handle:
        temp_path = Path(handle.name)
        try:
            handle.write(data)
            handle.close()
            temp_path.replace(path)
        finally:
            temp_path.unlink(missing_ok=True)


def select_vault():
    return subprocess.check_output(
        ["/usr/bin/osascript", "-e", 'POSIX path of (choose folder with prompt "选择 Obsidian Vault 根目录")'],
        text=True
    ).rstrip("\n")


def install_extension():
    source = Path(__file__).resolve().parent / "extension"
    destination = SUPPORT / "extension"
    if source == destination:
        if not (destination / "manifest.json").is_file():
            raise ValueError("找不到 Safari 扩展文件。请从完整的发行包运行安装。")
        return destination
    if not (source / "manifest.json").is_file():
        raise ValueError("找不到 Safari 扩展文件。请从完整的发行包运行安装。")
    # Write the manifest last so a Safari reload sees the assets for that version.
    files = sorted(source.rglob("*"), key=lambda entry: entry.name == "manifest.json")
    for entry in files:
        relative = entry.relative_to(source)
        if entry.is_file() and not any(part.startswith(".") for part in relative.parts):
            private_write(destination / relative, entry.read_bytes())
    return destination


def installed_python(installed):
    if PLIST_FILE.exists():
        try:
            args = plistlib.loads(PLIST_FILE.read_bytes()).get("ProgramArguments", [])
            if (isinstance(args, list) and len(args) == 3
                    and args[1:] == [str(installed), "serve"]
                    and isinstance(args[0], str) and Path(args[0]).is_absolute()
                    and Path(args[0]).is_file() and os.access(args[0], os.X_OK)):
                return args[0]
        except (OSError, ValueError, AttributeError, plistlib.InvalidFileException):
            pass
    return sys.executable


def wait_for_bridge(token):
    for _ in range(12):
        connection = HTTPConnection(HOST, PORT, timeout=1)
        try:
            connection.request("GET", "/health", headers={"Authorization": "Bearer " + token})
            with connection.getresponse() as response:
                if response.status == 200 and json.loads(response.read())["ok"]:
                    return
                if response.status == 409:
                    raise ValueError("桥接程序已启动，但无法访问 Vault。请检查 macOS 文件权限。")
        except (OSError, HTTPException, KeyError, json.JSONDecodeError):
            pass
        finally:
            connection.close()
        time.sleep(0.25)
    raise ValueError(f"本地桥接程序未就绪。请检查端口 {PORT} 和日志 {SUPPORT / 'bridge.log'}。")


def install(path, choose_vault=False):
    if sys.platform != "darwin":
        raise ValueError("安装命令需要在 macOS 上运行。")
    if sys.version_info < (3, 9):
        raise ValueError("请安装 Python 3.9 或更新版本。")
    settings = read_config() if CONFIG_FILE.exists() else None
    if not path:
        path = settings["vault"] if settings and not choose_vault else select_vault()
    vault = vault_path(path)
    SUPPORT.mkdir(mode=0o700, parents=True, exist_ok=True)
    token = settings["token"] if settings else secrets.token_hex(32)
    extension = install_extension()
    installed = SUPPORT / "bridge.py"
    private_write(installed, Path(__file__).read_bytes())
    private_write(CONFIG_FILE, json.dumps({"vault": str(vault), "token": token}).encode("utf-8"))

    job = {
        "Label": LABEL,
        "ProgramArguments": [installed_python(installed), str(installed), "serve"],
        "RunAtLoad": True,
        "KeepAlive": {"SuccessfulExit": False},
        "StandardOutPath": str(SUPPORT / "bridge.log"),
        "StandardErrorPath": str(SUPPORT / "bridge.log"),
        "ThrottleInterval": 10
    }
    private_write(PLIST_FILE, plistlib.dumps(job))
    domain = f"gui/{os.getuid()}"
    subprocess.run(["/bin/launchctl", "bootout", f"{domain}/{LABEL}"], capture_output=True, check=False)
    subprocess.run(["/bin/launchctl", "bootstrap", domain, str(PLIST_FILE)], check=True)
    wait_for_bridge(token)
    print(f"本地桥接已就绪 · Vault：{vault}")
    print(f"Safari 临时扩展目录：{extension}")
    print("将下面的连接密钥粘贴到 Safari 扩展设置。")
    print(token)


def status():
    extension_manifest = SUPPORT / "extension" / "manifest.json"
    if not CONFIG_FILE.is_file() or not extension_manifest.is_file():
        raise ValueError("安装文件不完整。请先运行 python3 bridge.py install。")
    settings = read_config()
    version = json.loads(extension_manifest.read_text(encoding="utf-8"))["version"]
    wait_for_bridge(settings["token"])
    print(f"已安装扩展文件 {version} · 本地桥接已连接 · Vault 可访问")


def uninstall():
    if sys.platform != "darwin":
        raise ValueError("卸载命令需要在 macOS 上运行。")
    domain = f"gui/{os.getuid()}"
    result = subprocess.run(
        ["/bin/launchctl", "bootout", f"{domain}/{LABEL}"], capture_output=True, text=True
    )
    if result.returncode not in (0, 3, 113):
        raise ValueError(result.stderr.strip() or "无法停止桥接程序。")
    PLIST_FILE.unlink(missing_ok=True)
    for name in ("bridge.py", "config.json", "bridge.log"):
        (SUPPORT / name).unlink(missing_ok=True)
    print(f"Safari 扩展文件仍位于 {SUPPORT / 'extension'}，可在 Safari 移除扩展后删除。")
    print("本地桥接程序已移除。")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    installer = commands.add_parser("install", help="选择 Vault 并启动登录时运行的本地桥接程序")
    installer.add_argument("vault", nargs="?", help="Vault 根目录。首次安装时省略会弹出文件夹选择器")
    installer.add_argument("--choose-vault", action="store_true", help="重新打开 Vault 文件夹选择器")
    commands.add_parser("status", help="检查已安装的扩展文件和本地桥接连接")
    commands.add_parser("serve", help="使用已保存的配置运行本地桥接程序")
    commands.add_parser("uninstall", help="移除本地桥接程序")
    args = parser.parse_args()

    try:
        if args.command == "install":
            if args.vault and args.choose_vault:
                installer.error("请在 Vault 路径和 --choose-vault 中选择一种。")
            install(args.vault, args.choose_vault)
        elif args.command == "status":
            status()
        elif args.command == "uninstall":
            uninstall()
        else:
            settings = read_config()
            with new_server(settings["vault"], settings["token"]) as server:
                server.serve_forever()
    except KeyboardInterrupt:
        pass
    except (KeyError, OSError, ValueError, subprocess.CalledProcessError) as error:
        parser.exit(1, f"错误：{error}\n")


if __name__ == "__main__":
    main()
