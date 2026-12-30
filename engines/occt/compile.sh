#!/bin/sh
set -eu
export SOURCE_DATE_EPOCH=0 LC_ALL=C
cmake -S . -B /build -DCMAKE_BUILD_TYPE=Release -DCMAKE_CXX_FLAGS_RELEASE="-O1 -DNDEBUG" \
    -DBUILD_LIBRARY_TYPE=Static -DBUILD_USE_PCH=ON \
    -DBUILD_MODULE_FoundationClasses=OFF -DBUILD_MODULE_ModelingData=OFF \
    -DBUILD_MODULE_ModelingAlgorithms=OFF -DBUILD_MODULE_DataExchange=OFF \
    -DBUILD_MODULE_ApplicationFramework=OFF -DBUILD_MODULE_Visualization=OFF \
    -DBUILD_MODULE_Draw=OFF -DBUILD_ADDITIONAL_TOOLKITS="TKDESTEP TKOffset TKFeat TKMesh" \
    -DUSE_FREETYPE=OFF -DUSE_TK=OFF -DUSE_XLIB=OFF -DUSE_OPENGL=OFF -Wno-dev
cmake --build /build --parallel 4 > /tmp/compile.log || {
    grep -i -m 12 'error\|failed' /tmp/compile.log >&2 || true
    exit 1
}
g++ -std=c++17 -O1 -DNDEBUG -DNo_Exception -DOCCT_NO_PLUGINS -I/build/include/opencascade \
    /test/reference.cpp -Wl,--start-group /build/lin64/gcc/lib/libTK*.a -Wl,--end-group \
    -pthread -ldl -s -o reference
