#!/usr/bin/env bash
# Build the external laminar tools from source for allineate.levelsets (issue #156). Run on a compute node.
#   EXT: directory holding the clones (default $ALLINEATE_WORK/ext).
# Every repository is pinned to the commit the design note's results were built from (docs/models/LEVELSETS.md);
# an existing clone is checked out at that commit, and the build fails if the commit is not reachable.
# LAYNII: make (C++). CBS Tools: javac on the classes nighres's volumetric_layering uses, plus LayeringDriver (this
# folder), which replaces nighres's JCC wrapper so only a JDK is needed. When javac is missing, an exact Eclipse
# Temurin JDK release is fetched and its SHA-256 checked (the build stops on a mismatch). Prints the environment
# variables allineate.levelsets reads.
set -euo pipefail
EXT=${EXT:-${ALLINEATE_WORK:?set ALLINEATE_WORK or EXT}/ext}
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)

# repository  commit (built 2026-12-20)
PINS=(
  "layerfMRI/LAYNII aaef98b9510a8d574a26f9368e2b4a50ddd05928"
  "piloubazin/cbstools-public dd77c75cb89c7c49b0598e6b3099d7214b568e37"
  "nighres/nighres 4ab885623863a8a92b1ab250b5b0605721c445e4"
)
JDK_VERSION="17.0.21.1+2"
JDK_URL="https://github.com/adoptium/temurin17-binaries/releases/download/jdk-17.0.21.1%2B2/OpenJDK17U-jdk_x64_linux_hotspot_17.0.21.1_2.tar.gz"
JDK_SHA256="0b0ac5eab6db6abaec68c9913bcddb31321e5da411c45073d520d9c125e6f7b4"

mkdir -p "$EXT"
cd "$EXT"
for pin in "${PINS[@]}"; do
  read -r repo commit <<<"$pin"
  dir=$(basename "$repo")
  [ -d "$dir" ] || git clone --recursive "https://github.com/$repo" "$dir"
  git -C "$dir" cat-file -e "$commit^{commit}" 2>/dev/null || git -C "$dir" fetch origin
  git -C "$dir" -c advice.detachedHead=false checkout -q "$commit"
  git -C "$dir" submodule update --init --recursive -q
  [ "$(git -C "$dir" rev-parse HEAD)" = "$commit" ] || { echo "$dir is not at $commit" >&2; exit 1; }
  echo "$dir $commit"
done

(cd LAYNII && make -j"${NPROC:-8}" LN2_LAYERS LN2_RIMIFY)

if ! command -v javac >/dev/null && [ ! -x "$EXT/jdk/bin/javac" ]; then
  rm -rf jdk-dl && mkdir jdk-dl
  curl -sSfL -o jdk-dl/jdk.tgz "$JDK_URL"
  echo "$JDK_SHA256  jdk-dl/jdk.tgz" | sha256sum -c - || { echo "JDK checksum mismatch" >&2; rm -rf jdk-dl; exit 1; }
  tar -C jdk-dl -xzf jdk-dl/jdk.tgz
  mv "jdk-dl/jdk-${JDK_VERSION}" "$EXT/jdk"
  rm -rf jdk-dl
fi
[ -x "$EXT/jdk/bin/javac" ] && export PATH="$EXT/jdk/bin:$PATH"
javac -version

cd cbstools-public
source "$EXT/nighres/cbstools-lib-files.sh"                # the library file list nighres's build.sh compiles
CP=".:lib/Jama-mipav.jar:lib/commons-math3-3.5.jar"
javac -nowarn -encoding UTF-8 -cp "$CP" de/mpg/cbs/core/laminar/LaminarVolumetricLayering.java \
  de/mpg/cbs/core/surface/SurfaceProbabilityToLevelset.java "${cbstools_files[@]}"
mkdir -p "$EXT/cbstools-driver"
javac -nowarn -cp "$EXT/cbstools-public" -d "$EXT/cbstools-driver" "$HERE/cbstools/LayeringDriver.java"
JAVA_BIN=$(command -v java)
echo "export LAYNII_DIR=$EXT/LAYNII"
echo "export CBSTOOLS_CP=$EXT/cbstools-public:$EXT/cbstools-public/lib/Jama-mipav.jar:$EXT/cbstools-public/lib/commons-math3-3.5.jar:$EXT/cbstools-driver"
echo "export JAVA=$JAVA_BIN"
