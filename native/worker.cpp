// A single owner of a resident Whisper context. No socket, temporary audio file,
// or network access. stdio frames: uint32 LE length followed by payload bytes.
#include "whisper.h"
#include <algorithm>
#include <cstdint>
#include <cstdio>
#include <memory>
#include <string>
#include <thread>
#include <vector>

static bool frame(const std::string &text) {
    uint32_t n = static_cast<uint32_t>(text.size());
    unsigned char h[4] = {static_cast<unsigned char>(n), static_cast<unsigned char>(n>>8), static_cast<unsigned char>(n>>16), static_cast<unsigned char>(n>>24)};
    return fwrite(h,1,4,stdout)==4 && fwrite(text.data(),1,n,stdout)==n && fflush(stdout)==0;
}
int main(int argc, char **argv) {
    if (argc != 2) return 2;
    auto params = whisper_context_default_params();
    std::unique_ptr<whisper_context, decltype(&whisper_free)> ctx(whisper_init_from_file_with_params(argv[1],params),whisper_free);
    if (!ctx || !frame("ready")) return 3;
    unsigned char h[4];
    while (fread(h,1,4,stdin)==4) {
        uint32_t n=uint32_t(h[0])|(uint32_t(h[1])<<8)|(uint32_t(h[2])<<16)|(uint32_t(h[3])<<24);
        if (!n || n%2 || n>16000*2*20) return 4;
        std::vector<uint8_t> bytes(n);
        if (fread(bytes.data(),1,n,stdin)!=n) return 5;
        std::vector<float> audio(n/2);
        for (size_t i=0;i<audio.size();++i) audio[i]=int16_t(uint16_t(bytes[2*i])|(uint16_t(bytes[2*i+1])<<8))/32768.0f;
        auto p=whisper_full_default_params(WHISPER_SAMPLING_GREEDY);
        p.n_threads=std::max(1u,std::min(6u,std::thread::hardware_concurrency()));
        p.print_progress=p.print_realtime=p.print_special=p.print_timestamps=false;
        p.no_timestamps=true; p.suppress_nst=true; p.no_context=true; p.language="en";
        if (whisper_full(ctx.get(),p,audio.data(),static_cast<int>(audio.size()))!=0) return 6;
        std::string text;
        for(int i=0;i<whisper_full_n_segments(ctx.get());++i) text+=whisper_full_get_segment_text(ctx.get(),i);
        if(!frame(text)) return 7;
    }
    return 0;
}
