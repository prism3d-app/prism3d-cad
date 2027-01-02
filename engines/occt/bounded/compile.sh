#!/bin/sh
# Inside the pinned upstream builder. Only the static libraries are reused.
set -eu
export LC_ALL=C SOURCE_DATE_EPOCH=0 EMCC_CORES=1 BINARYEN_CORES=1
occt=/workspace/occt
facade=/input/wrapper/facade

for source in src adm CMakeLists.txt; do
    diff -rq "$occt/$source" "/input/occt/$source"
done
cd /tmp
mkdir -p objects/src objects/generated
for source in "$facade"/src/*.cpp "$facade"/generated/*.cpp; do
    name=${source##*/}
    group=${source%/*}
    group=${group##*/}
    case "$name" in wasi_*) continue ;; esac
    em++ -std=c++17 -O3 -fwasm-exceptions -msimd128 -DIGNORE_NO_ATOMICS=1 -DOCCT_NO_PLUGINS \
        -I"$occt/build/include/opencascade" -I"$facade/include" \
        -w -c "$source" -o "objects/$group/$name.o"
done

set -- objects/generated/*.o objects/src/*.o
for library in "$occt"/build/lin32/clang/lib/libTK*.a; do
    case "${library##*/}" in
        libTKDEIGES.a|libTKStd.a|libTKStdL.a|libTKBin.a|libTKBinL.a|libTKBinXCAF.a|\
        libTKBinTObj.a|libTKXml.a|libTKXmlL.a|libTKXmlXCAF.a|libTKXmlTObj.a|libTKTObj.a|\
        libTKDEVRML.a|libTKDEOBJ.a|libTKDEPLY.a|libTKDECascade.a|libTKXMesh.a|\
        libTKFeat.a|libTKHelix.a) continue ;;
    esac
    set -- "$@" "$library"
done

# Keep the normal OCCT/Embind exception boundaries but remove dynamic JS,
# Node/server initialization and generated filesystem access.
em++ -lembind -O2 -g2 -fwasm-exceptions -msimd128 -mtail-call --no-entry \
    -sINITIAL_MEMORY=268435456 -sALLOW_MEMORY_GROWTH=0 -sABORTING_MALLOC=1 \
    -sSTACK_SIZE=8388608 -sSTACK_OVERFLOW_CHECK=2 \
    -sENVIRONMENT=worker -sDYNAMIC_EXECUTION=0 -sFILESYSTEM=0 \
    '-sINCOMING_MODULE_JS_API=["instantiateWasm"]' \
    -sWASM_BIGINT=1 -sEXPORT_ES6=1 -sMODULARIZE=1 -sEXPORT_NAME=createOcctWasm \
    '-sEXPORTED_RUNTIME_METHODS=["HEAP32","HEAPF32","HEAPU32","stackSave","stackRestore"]' \
    -sEXPORT_EXCEPTION_HANDLING_HELPERS=1 \
    --pre-js "$facade/js/exception_boundary.js" --post-js "$facade/js/symbol_dispose.js" \
    "$@" -o /out/occt-wasm.js
chmod a+r /out/occt-wasm.js /out/occt-wasm.wasm
