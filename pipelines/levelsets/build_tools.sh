#!/usr/bin/env bash
# Build the external laminar tools from source for hwseg.levelsets (issue #156). Run on a compute node.
#   EXT: directory holding the clones (default $HWSEG_WORK/ext). Clones (git clone --recursive):
#     https://github.com/layerfMRI/LAYNII  https://github.com/piloubazin/cbstools-public  https://github.com/nighres/nighres
# LAYNII: make (C++). CBS Tools: javac on the classes nighres's volumetric_layering uses, plus LayeringDriver (this
# folder), which replaces nighres's JCC wrapper so only a JDK is needed. A JDK is fetched (Eclipse Temurin 17) when
# javac is missing. Prints the environment variables hwseg.levelsets reads.
set -euo pipefail
EXT=${EXT:-${HWSEG_WORK:?set HWSEG_WORK or EXT}/ext}
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
cd "$EXT"
for r in layerfMRI/LAYNII piloubazin/cbstools-public nighres/nighres; do
  [ -d "$(basename $r)" ] || git clone --recursive "https://github.com/$r" "$(basename $r)"
done
(cd LAYNII && make -j"${NPROC:-8}" LN2_LAYERS LN2_RIMIFY)
if ! command -v javac >/dev/null && [ ! -x "$EXT/jdk/bin/javac" ]; then
  mkdir -p jdk-dl && (cd jdk-dl && curl -sSL -o jdk.tgz \
    https://api.adoptium.net/v3/binary/latest/17/ga/linux/x64/jdk/hotspot/normal/eclipse && sha256sum jdk.tgz \
    && tar xzf jdk.tgz && mv jdk-17* ../jdk) && rm -rf jdk-dl
fi
[ -x "$EXT/jdk/bin/javac" ] && export PATH="$EXT/jdk/bin:$PATH"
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
