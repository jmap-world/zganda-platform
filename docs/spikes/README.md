# Archived spikes

Each folder is the final tree of a throwaway branch, kept as a frozen record of what
[`../SPIKES.md`](../SPIKES.md) measured. The files are not run, built or maintained: paths inside
them (such as `spikes/kde/...`) name the branch's layout, and the workflows sit in `workflows/`,
outside `.github/workflows/`, so GitHub never runs them. The branches were deleted after this
archive was made.

| Folder   | Branch's last commit                                               | What it is                                                                                                |
| -------- | ------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------- |
| `llvm/`  | `8c645cd656bfb99a5e617459169babfcb2a3a030ef9fea5b8002899b6e71e21a` | The LLVM archive, toolchain probes and ASan fuzz spike. Frozen record.                                    |
| `kde/`   | `caaee8007e61b8ffee628d87b8a328f7a385cb24821710f4d2f9f711fe8340f4` | The static Qt and KDE build, Kirigami hello program and C runtime probe, with its patches. Frozen record. |
| `media/` | `9f1af66dff0b090f37530bfb894dd6175b98c30272dad834a9e065f995f8c7ea` | The qtbase, QtPdf and Qt Multimedia builds with their check programs. Frozen record.                      |
