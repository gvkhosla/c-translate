cmake_minimum_required(VERSION 3.24)
project(meeting_sketch_binding LANGUAGES C CXX)
set(CMAKE_CXX_STANDARD 17)
set(BUILD_SHARED_LIBS OFF CACHE BOOL "" FORCE)
set(WHISPER_BUILD_TESTS OFF CACHE BOOL "" FORCE)
set(WHISPER_BUILD_EXAMPLES OFF CACHE BOOL "" FORCE)
set(WHISPER_BUILD_SERVER OFF CACHE BOOL "" FORCE)
set(GGML_NATIVE OFF CACHE BOOL "" FORCE)
set(GGML_METAL_EMBED_LIBRARY ON CACHE BOOL "" FORCE)
set(GGML_OPENMP OFF CACHE BOOL "" FORCE)
include(FetchContent)
# whisper.node 1.1.3 and its exact whisper.cpp submodule. Do not use the
# platform npm binary: it is linked with a macOS 15 deployment target.
FetchContent_Declare(binding_src
  URL https://codeload.github.com/mybigday/whisper.node/tar.gz/3e05649a6aab6c52bb566ef731231ba5296b7885
  URL_HASH SHA256=1a829e0387965862650f8616ca796e1a29e74f65aecd3916a452553e8d01276d
  SOURCE_SUBDIR src) # sources only; the upstream build assumes cmake-js
FetchContent_Declare(whisper_src
  URL https://codeload.github.com/ggml-org/whisper.cpp/tar.gz/978113305b2ead22249b881deafa131dc8884911
  URL_HASH SHA256=50a4f53700ef465691a77adb741ae09e70f0570ee26a240aca9a39323c07f060)
FetchContent_MakeAvailable(binding_src whisper_src)
add_library(whisper-addon MODULE
  ${binding_src_SOURCE_DIR}/src/addons.cc
  ${binding_src_SOURCE_DIR}/src/common.cpp
  ${binding_src_SOURCE_DIR}/src/WhisperContext.cpp
  ${binding_src_SOURCE_DIR}/src/ParakeetContext.cpp
  ${whisper_src_SOURCE_DIR}/examples/common-whisper.cpp)
target_include_directories(whisper-addon PRIVATE
  ../node_modules/node-api-headers/include ../node_modules/node-addon-api
  ${whisper_src_SOURCE_DIR}/examples ${whisper_src_SOURCE_DIR}/src)
target_compile_definitions(whisper-addon PRIVATE NAPI_VERSION=6)
target_link_libraries(whisper-addon PRIVATE whisper parakeet)
# Node-API symbols resolve against the running Electron executable.
target_link_options(whisper-addon PRIVATE "LINKER:-undefined,dynamic_lookup")
set_target_properties(whisper-addon PROPERTIES PREFIX "" OUTPUT_NAME "whisper" SUFFIX ".node"
  LIBRARY_OUTPUT_DIRECTORY "${CMAKE_BINARY_DIR}/out")
configure_file("${whisper_src_SOURCE_DIR}/LICENSE" "licenses/LICENSE-whisper.cpp" COPYONLY)
configure_file("${binding_src_SOURCE_DIR}/LICENSE" "licenses/LICENSE-whisper.node" COPYONLY)
configure_file("../node_modules/node-addon-api/LICENSE.md" "licenses/LICENSE-node-addon-api.md" COPYONLY)
configure_file("../node_modules/node-api-headers/LICENSE" "licenses/LICENSE-node-api-headers" COPYONLY)
