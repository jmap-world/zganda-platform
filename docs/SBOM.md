# The software bill of materials

Each variant of the platform has an SBOM in two formats, CycloneDX 1.7 (`sbom.cdx.json`) and
SPDX 3.0.1 JSON-LD (`sbom.spdx.json`). Both are written by `src/sbom/` from one record, which is
read from the pin table and the layers' build records, not by scanning what was built:

```sh
bun src/sbom/model.ts --variant <id> --records <dir> --out <dir>
```

`records` holds the `<layer>-<key>.record.json` of every layer of the variant. The command refuses
the documents unless each holds every data field of CISA's minimum elements (the table below), the
two say the same of every component (name, version, hash, licence and purl), and each passes its
format's own validator: CycloneDX CLI for CycloneDX, and spdx3-validate, which also runs SPDX's
SHACL shapes, for SPDX.

## What the documents hold

- **The platform**, the documents' subject: `zganda-platform`, at the commit of this repository it
  was built from, with the variant as a property.
- **One component for each pin each layer built**, as `<layer>/<name>@<version>`. A pin built in
  two layers is two components: qtbase is in `qt-tools-base`, for the host's Qt tools, and in
  `qt-base`. A component's kind comes from its layer's scope (`LAYERS` in `src/layers.ts`): the
  layers built once per platform, the toolchain and the host's Qt, hold tools, which run on the
  build machine (CycloneDX `application`); the layers of every platform, fonts and dictionaries,
  hold data; a variant's layers hold libraries. Each has its producer, version, purl, CPE where
  the pin gives one, the SHA-256 of the archive the build fetched for it (its source, or for LLVM
  the platform's binary release), and its licence as an SPDX expression, or
  `NOASSERTION` where upstream states none for the whole: the dictionaries each carry their own,
  and their texts ship in `share/zganda-platform/licenses/<component>/`.
- **LLVM's runtimes on Linux**, `toolchain/llvm-runtimes@<version>`: the toolchain layer builds
  libc++, libc++abi, libunwind and compiler-rt's builtins from LLVM's source with the platform's
  hardening, and every program links them statically, so they are a library of the product, not
  a tool. Their hash is that of the source archive; their options are the runtime build's.
- **Patches**, in CycloneDX's `pedigree.patches`, with the patch file as `diff.url`. A CycloneDX
  patch has no hash, so each patch's SHA-256 is a component property
  `zganda-platform:patch-sha256`, as `sha256sum` prints it.
- **The build environment**, in CycloneDX's `formulation` and in SPDX's `build_Build` elements, one
  for each layer's build: the layer archive it packed, with its SHA-256 (a workflow output in
  CycloneDX, a `software_File` the build `hasOutput` in SPDX), the flags, each component's options,
  the compilers that built it as each reports its version (`compiler:cc`, `compiler:cxx`), every key
  of the layer record's environment (on Windows the pinned compiler's `_MSC_FULL_VER` and the
  Windows SDK the runner provided; on macOS Xcode; the build tools and their checksums), and on
  Linux every package apt installed, with the packages it pulled in, as a
  `pkg:deb/ubuntu/<name>@<version>` purl with its `arch` and `distro`. These packages are not
  components: none is packed into a layer.
- **VEX statements** in CycloneDX, one for each feature a pin leaves out (`omitted`), such as
  FFmpeg's encoders: state `not_affected`, justification `code_not_present`.
- **FFmpeg's decoders, demuxers and parsers**, as its options enable them, in the properties
  `zganda-platform:enabled-decoder`, `-demuxer` and `-parser` (CycloneDX component properties, and
  SPDX annotations of the form `<name>=<value>`). Qt's FFmpeg back end reports as decodable only
  what it can also encode, so with a decode-only FFmpeg `QMediaFormat` lists nothing; consumers
  read these lists instead.

Every property and annotation name starts with `zganda-platform:`. Both documents carry the same
serial number, a UUID made from the model's SHA-256, its timestamp included, so the SBOM written
again for the same build has another: CycloneDX's `serialNumber`, and the
`urn:uuid:` IRI of the SPDX document.

## CISA's minimum elements

The data fields of CISA's *2026 Minimum Elements for a Software Bill of Materials* (version 2.1,
29 July 2026, Appendix A), and where each document holds them. `src/sbom/cisa.ts` checks every
element marked in the document; the test generates one case per row. The rows are grouped, the
SBOM's metadata first; Appendix A lists them alphabetically.

| Element | CISA's definition | CycloneDX 1.7 | SPDX 3.0.1 |
| --- | --- | --- | --- |
| SBOM Author | The name of the entity that creates the SBOM data for the target component | `metadata.authors[].name` | `CreationInfo.createdBy` → `Organization.name` |
| SBOM Author Signature | A digital signature attributable to the SBOM author | Outside the document: the GitHub artifact attestation signed for it through Sigstore | Outside the document: as for CycloneDX |
| SBOM Data Format Name | The name of the data format used to represent the SBOM data | `bomFormat` (`CycloneDX`) | `@context`, SPDX's context document |
| SBOM Data Format Version | Identifier designated by the SBOM data format to specify the version of the data format | `specVersion` (`1.7`) | `CreationInfo.specVersion` (`3.0.1`) |
| SBOM Generation Context | The relative software lifecycle phase and data available at the time the SBOM author generated the SBOM | `metadata.lifecycles[].phase` (`build`) | `software_Sbom.software_sbomType` (`build`) |
| SBOM Timestamp | Record of the date and time of the most recent update to the SBOM data | `metadata.timestamp` | `CreationInfo.created` |
| SBOM Tool Name | The name of the tool used by the SBOM author to generate or amend the SBOM | `metadata.tools.components[].name` | `CreationInfo.createdUsing` → `Tool.name` |
| SBOM Tool Version | Identifier for the version of the tool identified in the SBOM Tool Name element | `metadata.tools.components[].version` | `Tool.externalIdentifier`: its `packageUrl`, with the version (SPDX's `Tool` has no version field) |
| SBOM Version | Identifier designated by the SBOM author to specify a change in the SBOM document from a previously identified version or to indicate that it is the first version | `serialNumber`, with `version` | `SpdxDocument.spdxId`, the same `urn:uuid:` |
| Component Producer | The name of an entity that creates, defines, and identifies components | `components[].manufacturer.name` | `software_Package.originatedBy` → `Organization.name` |
| Component Name | The name assigned by the component producer to a software component | `components[].name` | `software_Package.name` |
| Component Version | Identifier used by the component producer to specify a change in a software component from a previously identified version or to indicate that it is the first version | `components[].version` | `software_Package.software_packageVersion` |
| Component Identifiers | Identifiers used to identify a component or serve as a look-up key for relevant databases | `components[].purl`, `components[].cpe` | `software_Package.software_packageUrl`, `externalIdentifier` (`cpe23`) |
| Component Hash Value | The output generated from applying a cryptographic hash algorithm to an executable component artifact | `components[].hashes[].content`: the SHA-256 of the archive the build fetched for the component. The executable artifact that ships it, the layer archive, has its SHA-256 on its build's workflow output (`formulation[].workflows[].outputs[].resource.externalReference.hashes[]`) | `software_Package.verifiedUsing[].hashValue`: as for CycloneDX. The layer archive is a `software_File` with its own `verifiedUsing`, which its `build_Build` `hasOutput` |
| Component Hash Algorithm | The cryptographic algorithm used to compute the Component Hash Value of the software component | `components[].hashes[].alg` (`SHA-256`) | `software_Package.verifiedUsing[].algorithm` (`sha256`) |
| Component License | The identifiers for the licenses under which the software component is available | `components[].licenses[]`: `expression`, or `license.name` `NOASSERTION` | `Relationship` `hasDeclaredLicense` → `simplelicensing_LicenseExpression`, or `expandedlicensing_NoAssertionLicense` |
| Component Dependency Relationship | The relationship between two components, where one component is necessary for the operation of the other | `dependencies[]`: the platform `dependsOn` each component | `Relationship` `contains`, from the platform to each component |

A layer archive holds every component its layer built, so no component has an executable artifact of
its own; each component's hash is that of what the build fetched for it, which the pins check before
every build, and the archive that ships it is hashed on the build that packed it. The SBOM Author
Signature is the attestation `gh attestation verify` checks; the document cannot hold its own
signature.

## Validation

`just schemas` fetches the documents spdx3-validate reads (SPDX's JSON schema, its model with the
SHACL shapes, and the JSON-LD context), as the `[[schema]]` entries of `pins/environment.toml`
name them, and checks each SHA-256. spdx3-validate downloads them from spdx.org whenever it runs
and has no option to read files; `src/sbom/offline/sitecustomize.py`, which Python loads from
`PYTHONPATH`, answers its requests from the fetched copies and refuses any other address. CycloneDX
CLI holds the CycloneDX 1.7 schema itself.
