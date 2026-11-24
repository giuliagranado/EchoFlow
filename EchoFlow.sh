#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$SCRIPT_DIR"

add_path_dir() {
  local dir="$1"
  if [ -d "$dir" ]; then
    case ":$PATH:" in
      *":$dir:"*) ;;
      *) PATH="$PATH:$dir" ;;
    esac
  fi
}

# Adiciona diretórios padrão de Node e ferramentas (nvm/fnm/volta/asdf/mise/user)
if [ -d "$HOME/.nvm/versions/node" ]; then
  while IFS= read -r ver_bin; do
    add_path_dir "$ver_bin"
  done < <(ls -1d "$HOME/.nvm/versions/node"/*/bin 2>/dev/null | sort -rV || true)
fi
if [ -d "$HOME/.local/share/fnm/node-versions" ]; then
  while IFS= read -r ver_bin; do
    add_path_dir "$ver_bin"
  done < <(ls -1d "$HOME/.local/share/fnm/node-versions"/*/installation/bin 2>/dev/null | sort -rV || true)
fi

add_path_dir "$HOME/.volta/bin"
add_path_dir "$HOME/.asdf/shims"
add_path_dir "$HOME/.local/share/mise/shims"
add_path_dir "$HOME/.local/bin"
add_path_dir "$HOME/.gemini/bin"
add_path_dir "$HOME/.gemini/antigravity/bin"
add_path_dir "$HOME/.claude/local"
add_path_dir "$HOME/.claude/bin"
add_path_dir "$HOME/.npm-global/bin"
add_path_dir "/usr/local/bin"
add_path_dir "/snap/bin"
export PATH

if ! command -v node >/dev/null 2>&1; then
  echo "[EchoFlow] Erro: Node.js >= 20 não encontrado no PATH." >&2
  echo "Instale via nvm ou gerenciador de pacotes (ex.: sudo apt install nodejs npm) e tente novamente." >&2
  exit 1
fi

NODE_BIN="$(command -v node)"
NODE_VER="$("$NODE_BIN" -v)"
NODE_MAJOR="$(printf '%s' "$NODE_VER" | sed -E 's/^v([0-9]+)\..*/\1/')"
if ! [[ "$NODE_MAJOR" =~ ^[0-9]+$ ]] || [ "$NODE_MAJOR" -lt 20 ]; then
  echo "[EchoFlow] Erro: Node.js >= 20 é obrigatório (encontrado: $NODE_VER em $NODE_BIN)." >&2
  exit 1
fi

cd "$REPO_ROOT"
exec "$NODE_BIN" "$REPO_ROOT/app/desktop.mjs" "$@"
