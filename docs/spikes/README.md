# Archived spikes

Each folder is the final tree of a throwaway branch, kept as a frozen record of what
[`../SPIKES.md`](../SPIKES.md) measured. The files are not run, built or maintained: paths inside
them (such as `spikes/kde/...`) name the branch's layout, and the workflows sit in `workflows/`,
outside `.github/workflows/`, so GitHub never runs them. The branches were deleted after this
archive was made.

| Folder | Branch's last commit | What it is |
| --- | --- | --- |
| `llvm/` | `8c645cd656bfb99a5e617459169babfcb2a3a030ef9fea5b8002899b6e71e21a` | The LLVM archive, toolchain probes and ASan fuzz spike. Frozen record. |
| `kde/` | `caaee8007e61b8ffee628d87b8a328f7a385cb24821710f4d2f9f711fe8340f4` | The static Qt and KDE build, Kirigami hello program and C runtime probe, with its patches. Frozen record. |
| `media/` | `9f1af66dff0b090f37530bfb894dd6175b98c30272dad834a9e065f995f8c7ea` | The qtbase, QtPdf and Qt Multimedia builds with their check programs. Frozen record. |
| `build-probe/` | `17c3080f08ded2477ca8325b7d292d547d2fe0eef77177199ec5df31439a7885` | The apt closures of a narrow and a full install in the pinned container, and `unshare` in it. Frozen record. |
| `tools-windows/` | `951002947aa36e67d848ecd68f2a870458e0dedf96d4481c63f3486e8d9b7d7a` | The `[[tool]]` installs on both Windows runners, which ran `bun src/tools.ts install` of the work branch's tree; the commit named is the work branch's, whose `src/tools.ts` and `src/tool-installs.ts` are byte-identical to the files the spike ran. Frozen record. |
| `msvc-pin/` | `0d880f6e3b77723b73eb13212ecfe5b1a89d7b4aacbd9ef49fb1bc62c23abe86` | The install of one fixed Build Tools release's MSVC beside the runner's Visual Studio. The final tree runs the two arm64 installs; the branch's two earlier commits, `ac98b60` and `7da5497`, ran the x64 installs and the versioned components that "Pinning MSVC" in `../SPIKES.md` reports. Frozen record. |
| `windows-x64/` | `248cc6d8dbac81ef49b020a84892b3b06c9644fb6dae7792b1ff2b675957de1f` | The survey of `C:` on windows-2025, the timed deletion of preinstalled software, the check for MSVC's C1083 fault under `/GL`, a processor benchmark, and the release `qt-base` of build run 49892103194 built again, from that run's artifacts at its commit, after `C:` is freed, with the processor and disks sampled. The final tree runs the step `layer.yml` took, and times the deletions it leaves out; the branch's earlier commits ran the survey, the C1083 check and the first `qt-base` (`f6f1d21`, run 49999487451), the Linux benchmark (`1712fa6`, run 50008778892) and longer lists of deletions (`aeec538`, run 50009702586). `bench.ts` and `below.json` were reformatted by Oxfmt when archived, whitespace only; the other files are byte-identical to the branch's last commit. Frozen record. |
