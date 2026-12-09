cmake_minimum_required(VERSION 3.16)
project(qvina)
set (CMAKE_CXX_STANDARD 14)

if (BUILD_SUB_CMAKE)
    if(UNIX AND NOT APPLE)
        set(OS "Linux")
    elseif(UNIX AND APPLE)
        set(OS "macOS")
    elseif(WIN32)
        set(OS "win32")
    endif()
    if(${CMAKE_SYSTEM_PROCESSOR} MATCHES "aarch64")
        set(CMAKE_LIBRARY_OUTPUT_DIRECTORY ${CMAKE_BINARY_DIR}../../../../../DockingInterface/DockingInterface/C_Dynamic_Libs/${OS}/arm64)
    else()
        set(CMAKE_LIBRARY_OUTPUT_DIRECTORY ${CMAKE_BINARY_DIR}../../../../../DockingInterface/DockingInterface/C_Dynamic_Libs/${OS}/${CMAKE_SYSTEM_PROCESSOR})
    endif()
endif()

if(NOT CMAKE_BUILD_TYPE)
    set(CMAKE_BUILD_TYPE Release)
endif(NOT CMAKE_BUILD_TYPE)
# -DNDEBUG disables the assert() calls that otherwise run in the innermost grid and scoring
# loops (VINA_CHECK stays on, it is unconditional); the hand-written
# build/linux/release/Makefile already passes it.
# One portable build for every CPU: measured, -march=x86-64-v3/native give ~3% at most.
# -ffp-contract=off stops the compiler fusing multiply-add where the CPU allows it, which
# shifts scores at a fixed seed (measured with -march=native); it keeps builds comparable.
# On x86-64 without -march it is a no-op; on targets whose baseline has fused multiply-add
# (aarch64, Apple) it is what keeps this build equal to the reference outputs.
set(CMAKE_CXX_FLAGS_RELEASE "-O3 -DNDEBUG -ffp-contract=off -flto=auto")
include_directories(src/lib)

if(POLICY CMP0167)
    cmake_policy(SET CMP0167 OLD)
endif()
if (BOOST_ROOT)
    include_directories(${BOOST_ROOT}/include)
    include_directories(${BOOST_ROOT}/lib)
    set(Boost_INCLUDE_DIRS "${BOOST_ROOT}/include")
    set(Boost_NO_SYSTEM_PATHS TRUE)
    set(Boost_NO_BOOST_CMAKE TRUE)
endif()
find_package(Boost COMPONENTS program_options thread filesystem REQUIRED)
find_package(Threads REQUIRED)
message("-- Found Boost include files at ${Boost_INCLUDE_DIRS}")
message("-- Found Boost libraries at ${Boost_LIBRARIES}")
set(LIBS Boost::program_options Boost::thread Boost::filesystem Threads::Threads)


file(GLOB srcqvina
        "src/lib/*.h"
        "src/lib/*.cpp"
        "src/main/main.cpp")



option(BUILD_SHARED_LIB "Build qvinaDynamic shared library" OFF)
if (BUILD_SHARED_LIB OR BUILD_SUB_CMAKE)
    add_library(qvinaDynamic SHARED ${srcqvina})
    set_target_properties(qvinaDynamic PROPERTIES CXX_VISIBILITY_PRESET hidden)
    target_link_libraries(qvinaDynamic ${LIBS})
endif()

option(NEEDEX "Build CLI executable" ON)
if (NEEDEX)
    add_executable(qvina ${srcqvina} )
    set_target_properties(qvina PROPERTIES OUTPUT_NAME qvina2)
    target_link_libraries(qvina ${LIBS})
endif()
