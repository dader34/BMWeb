#!/usr/bin/env bash
# Lays out the gateway's programming engine: BMW's PSdZ web service and a
# trimmed Java runtime (jlink), in the folder the gateway looks for.
#
# - BMW's files go only to the output folder (default gateway/build/psdz,
#   git-ignored); it refuses an output folder git would track.
# - Put the result beside the gateway program as `psdz/`, or in the macOS
#   app's Contents/Resources/psdz.
#
#   scripts/bundle-psdz.sh WEBSERVICE_DIR JDK_HOME [OUT_DIR] [--data DATA_ROOT]
#
# WEBSERVICE_DIR holds Psdz-Webservice-*.jar and prodias/; JDK_HOME is a JDK
# 17 or newer with jlink. --data copies a folder holding psdzdata/ as data/.
set -euo pipefail

usage() {
    sed -n '10,13p' "$0" | sed 's/^# \{0,1\}//'
    exit 2
}

data=""
args=()
while [ $# -gt 0 ]; do
    case "$1" in
        --data) data="${2:?--data needs a folder}"; shift 2 ;;
        -h|--help) usage ;;
        *) args+=("$1"); shift ;;
    esac
done
[ ${#args[@]} -ge 2 ] || usage
ws="${args[0]}"
jdk="${args[1]}"
here="$(cd "$(dirname "$0")/.." && pwd)"
out="${args[2]:-$here/build/psdz}"

# modules the service needs beyond what jdeps sees: TLS, zip, locales, charsets
extra="jdk.crypto.ec,jdk.crypto.cryptoki,jdk.zipfs,jdk.localedata,jdk.charsets,java.xml.crypto,java.net.http,jdk.naming.dns,jdk.management,jdk.security.auth,jdk.security.jgss,java.security.sasl,jdk.xml.dom"

[ -x "$jdk/Contents/Home/bin/jlink" ] && jdk="$jdk/Contents/Home"
for tool in java jdeps jlink; do
    [ -x "$jdk/bin/$tool" ] || { echo "no $tool in $jdk/bin" >&2; exit 1; }
done
version="$("$jdk/bin/java" -XshowSettings:properties -version 2>&1 | sed -n 's/^ *java.specification.version = //p')"
[ "${version%%.*}" -ge 17 ] || { echo "the JDK is $version; 17 or newer is needed" >&2; exit 1; }

jar="$(ls "$ws"/Psdz-Webservice-*.jar 2>/dev/null | sort | tail -n 1)"
[ -n "$jar" ] || { echo "no Psdz-Webservice-*.jar in $ws" >&2; exit 1; }
[ -d "$ws/prodias" ] || { echo "no prodias folder in $ws" >&2; exit 1; }
if [ -n "$data" ] && [ ! -d "$data/psdzdata" ]; then
    echo "$data holds no psdzdata folder" >&2
    exit 1
fi

mkdir -p "$out"
out="$(cd "$out" && pwd)"
if git -C "$out" rev-parse --is-inside-work-tree >/dev/null 2>&1 \
    && ! git -C "$out" check-ignore -q "$out"; then
    echo "$out would be tracked by git; choose an ignored or outside folder" >&2
    exit 1
fi

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

echo "finding the modules the service uses..."
(cd "$work" && unzip -q "$jar" 'BOOT-INF/*')
found="$("$jdk/bin/jdeps" --ignore-missing-deps --multi-release "${version%%.*}" \
    --print-module-deps -q -R \
    --class-path "$work/BOOT-INF/lib/*:$ws/prodias/jars/*" "$work/BOOT-INF/classes")"
modules="$found,$extra"
echo "modules: $modules"

echo "building the runtime..."
rm -rf "$out/runtime"
compress="--compress=zip-6"
[ "${version%%.*}" -lt 21 ] && compress="--compress=2"
"$jdk/bin/jlink" --add-modules "$modules" --strip-debug --no-header-files \
    --no-man-pages "$compress" --output "$out/runtime"

echo "copying the service..."
rm -rf "$out/webservice"
mkdir -p "$out/webservice"
cp "$jar" "$out/webservice/"
cp -R "$ws/prodias" "$out/webservice/"
cp "$ws"/*.xml "$out/webservice/" 2>/dev/null || true

if [ -n "$data" ]; then
    echo "copying the data..."
    rm -rf "$out/data"
    mkdir -p "$out/data"
    cp -R "$data/psdzdata" "$out/data/"
fi

"$out/runtime/bin/java" -version 2>&1 | head -n 1
du -sh "$out/runtime" "$out/webservice" ${data:+"$out/data"}
echo "bundle at $out"
