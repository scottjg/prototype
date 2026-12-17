"""Pack the native build's headers, exported symbols and reserved regions for Clang/WASI."""

from pathlib import Path
import json, shlex, subprocess, re, shutil

base = Path("runtime/build").resolve()
dest = Path("site/compiler")


def run(*args):
    return subprocess.check_output(args, cwd=base, text=True)


command = next(
    shlex.split(row["command"])
    for row in json.loads((base / "compile_commands.json").read_text())
    if row["file"].endswith("/main/main.c")
)
gcc = command[0]
nm = gcc[:-3] + "nm"
symbols = {}
for line in run(nm, "-g", "button_led.elf").splitlines():
    m = re.fullmatch(r"([a-f0-9]+) [ATW] ([A-Za-z_]\w*)", line)
    if m and m[2] != "app_main":
        symbols[m[2]] = int(m[1], 16)


def symbol(name):
    return int(
        next(
            row.split()[0]
            for row in run(nm, "button_led.elf").splitlines()
            if row.endswith(" " + name)
        ),
        16,
    )


text, data = symbol("bench_text"), symbol("bench_data")
api = {
    s: v
    for s, v in symbols.items()
    if s.startswith(("gpio_", "xTask", "vTask", "esp_timer_", "esp_rom_", "__", "_esp_error"))
    or s
    in "printf puts putchar putchar_r snprintf sprintf vprintf fflush setvbuf malloc calloc free realloc memset memcpy memcmp memmove strlen strcmp strcpy atoi abort".split()
}
script = (
    "ENTRY(app_main)\n"
    + "".join(f"PROVIDE({s} = {v:#x});\n" for s, v in api.items())
    + f"""
SECTIONS {{
 .data {data:#x} : {{
    LONG(app_main)
    *(.rodata .rodata.* .srodata* .data .data.* .sdata* .bss .bss.* .sbss* COMMON)
 }}
 .text {text:#x} : {{ *(.literal .literal.*) *(.text .text.*) }}
 /DISCARD/ : {{ *(.comment .note.* .eh_frame* .xtensa.* .xt.*) }}
}}
ASSERT(SIZEOF(.data) <= 16384, "Data exceeds 16 KiB")
ASSERT(SIZEOF(.text) <= 32768, "Code exceeds 32 KiB")
"""
)
ninja = next(
    l.split("=", 1)[1]
    for l in (base / "CMakeCache.txt").read_text().splitlines()
    if l.startswith("CMAKE_MAKE_PROGRAM:FILEPATH=")
)
deps = [
    Path(l.strip())
    for l in run(
        ninja, "-t", "deps", "esp-idf/main/CMakeFiles/__idf_main.dir/main.c.obj"
    ).splitlines()
    if l.strip().endswith(".h")
]
paths = [Path(a[2:]) for a in command if a.startswith("-I")]
paths += [
    Path(run(gcc, "-print-file-name=include").strip()).resolve(),
    Path(gcc).parents[1] / "xtensa-esp-elf/include",
]
headers = {}
for f in deps:
    root = next((p for p in paths if f.is_relative_to(p)), None)
    if not root:
        raise Exception(str(f))
    for i, p in enumerate(paths):
        if f.is_relative_to(p):
            headers[f"inc{i}/{f.relative_to(p)}"] = f.read_text()
flags = [a for a in command if a.startswith("-D")] + [
    "-isystem/inc" + str(i)
    for i in range(len(paths))
    if any(name.startswith("inc" + str(i) + "/") for name in headers)
]
(dest / "sdk.json").write_text(
    json.dumps(dict(text=text, data=data, headers=headers, flags=flags, script=script))
)
shutil.copyfile(base / "button_led.bin", dest / "runtime.bin")
for part in ("partition_table/partition-table.bin", "bootloader/bootloader.bin"):
    shutil.copyfile(base / part, dest.parent / Path(part).name)
print(len(headers), len(api), hex(text), hex(data))
