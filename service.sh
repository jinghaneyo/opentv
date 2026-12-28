#!/usr/bin/env bash
# OpenTV 서버를 백그라운드로 켜고 끈다. 화면은 web/dist의 빌드 결과를 보여 준다(npm run build).
# 사용법(Git Bash): bash service.sh {start|stop|status|restart}
#
# 실행 여부는 PID 파일이 아니라 "포트를 연 프로세스의 명령줄"로 판정한다.
# PC가 갑자기 꺼져도 낡은 기록이 남지 않고, 남의 프로세스를 끄지 않는다.
set -uo pipefail

PORT=41730 # 이 PC의 공통 포트 등록부에 적힌 값. 바꾸면 등록부도 함께 고친다.
URL="http://127.0.0.1:$PORT"
ROOT="$(cygpath -m "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)")"
ENTRY="$ROOT/server/index.ts"
LOG="$ROOT/.service.log"
STOP_FILE="$ROOT/.service.stop"

# MINE: 이 스크립트가 띄운 서버의 PID. OTHER: 같은 포트를 쓰는 다른 프로그램.
scan() {
  local out pid cmd
  MINE="" OTHER=""
  out="$(powershell.exe -NoProfile -Command "
    \$ErrorActionPreference = 'Stop'
    [Console]::OutputEncoding = [Text.Encoding]::UTF8
    Get-NetTCPConnection -State Listen | Where-Object LocalPort -eq $PORT |
      Select-Object -ExpandProperty OwningProcess -Unique | ForEach-Object {
        \$p = Get-CimInstance Win32_Process -Filter \"ProcessId=\$_\"
        \"\$_ \$(\$p.Name) \$(\$p.CommandLine -replace '\s+', ' ')\"
      }" </dev/null | tr -d '\r')" || { echo "포트 $PORT 상태를 확인하지 못했습니다." >&2; exit 1; }
  while read -r pid cmd; do
    [ -n "$pid" ] || continue
    if [[ "${cmd,,}" == *"${ENTRY,,}"* ]]; then
      MINE="$pid"
    else
      OTHER="${cmd%% *}, PID $pid"
    fi
  done <<<"$out"
}

alive() {
  tasklist //FI "PID eq $1" //NH 2>/dev/null | grep -qw "$1"
}

# 콘솔에서 분리해 띄우고 PID를 출력한다. 터미널을 닫아도 서버가 남는다.
# Windows는 다른 프로세스에 정상 종료 신호를 보낼 수 없다. 그래서 서버가 종료 요청 파일을
# 지켜보다가 자신의 SIGTERM 처리기를 불러 작업 취소와 자식 프로세스 정리를 마치고 끝난다.
launch() {
  OPENTV_PORT=$PORT node - "$ROOT" "$ENTRY" "$LOG" "$STOP_FILE" <<'NODE'
const { openSync } = require('node:fs');
const { spawn } = require('node:child_process');
const [cwd, entry, logFile, stopFile] = process.argv.slice(2);
const boot = `
  const { existsSync, rmSync } = require('node:fs');
  const { pathToFileURL } = require('node:url');
  const [entry, stopFile] = process.argv.slice(1);
  setInterval(() => {
    if (!existsSync(stopFile)) return;
    rmSync(stopFile, { force: true });
    process.emit('SIGTERM');
  }, 300);
  import(pathToFileURL(entry).href);
`;
const log = openSync(logFile, 'w');
const child = spawn(process.execPath, ['--experimental-strip-types', '-e', boot, entry, stopFile], {
  cwd,
  detached: true,
  windowsHide: true,
  stdio: ['ignore', log, log],
});
child.unref();
console.log(child.pid);
NODE
}

status() {
  scan
  if [ -n "$MINE" ]; then
    echo "상태: 실행 중 (PID $MINE)"
  elif [ -n "$OTHER" ]; then
    echo "상태: 중지됨 (다른 프로그램이 포트 $PORT 사용 중: $OTHER)"
  else
    echo "상태: 중지됨"
  fi
  echo "접근 URL: $URL"
}

start() {
  local pid
  scan
  if [ -n "$MINE" ]; then
    echo "이미 실행 중입니다 (PID $MINE)"
    echo "접근 URL: $URL"
    return 0
  fi
  if [ -n "$OTHER" ]; then
    echo "시작 실패: 다른 프로그램이 포트 $PORT 사용 중 ($OTHER)" >&2
    return 1
  fi
  rm -f "$STOP_FILE"
  pid="$(launch)" || return 1
  for _ in {1..60}; do
    # 웹 응답은 종료 처리기 등록보다 먼저 열린다. 이 기록이 나와야 stop이 정상 종료를 시킬 수 있다.
    if grep -qF "listening on $URL" "$LOG"; then
      echo "시작했습니다 (PID $pid)"
      echo "접근 URL: $URL"
      return 0
    fi
    alive "$pid" || break
    sleep 0.5
  done
  taskkill //F //PID "$pid" >/dev/null 2>&1
  echo "시작 실패. 기록: $LOG" >&2
  tail -n 10 "$LOG" >&2
  return 1
}

stop() {
  scan
  if [ -z "$MINE" ]; then
    echo "이미 중지되어 있습니다"
    return 0
  fi
  : >"$STOP_FILE"
  for _ in {1..40}; do
    if ! alive "$MINE"; then
      echo "중지했습니다"
      return 0
    fi
    sleep 0.5
  done
  rm -f "$STOP_FILE"
  echo "중지 실패: 서버가 끝나지 않았습니다. 강제로 끄려면: taskkill //F //PID $MINE" >&2
  return 1
}

case "${1:-}" in
  start | stop | status) "$1" ;;
  restart) stop && start ;;
  *)
    echo "사용법: bash service.sh {start|stop|status|restart}" >&2
    exit 2
    ;;
esac
