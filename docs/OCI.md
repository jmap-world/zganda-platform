# The platform in GHCR

Every artefact of the platform is pushed with oras to one repository,
`ghcr.io/jmap-world/zganda-platform`, as an OCI artefact. `src/oci-names.ts` holds every name this
page lists. Nothing is ever deleted and no tag is ever removed, so every digest an application's
history names stays fetchable.

## Media types

| Media type | What it is |
| --- | --- |
| `application/vnd.zganda.platform.layer.v1` | The artifact type of a layer's manifest |
| `application/vnd.zganda.platform.layer.v1.tar+gzip` | The one blob of a layer's manifest: its archive, `<layer>-<key>.tar.gz` |
| `application/vnd.zganda.platform.record.v1+json` | A layer's record, `<layer>-<key>.record.json`, attached to the layer: its artifact type and its blob's media type |
| `application/vnd.zganda.platform.variant.v1` | The artifact type of a variant's index |
| `application/vnd.cyclonedx+json` | A variant's CycloneDX 1.7 SBOM, attached to its index |
| `application/spdx+json` | A variant's SPDX 3.0.1 SBOM, attached to its index |
| `application/vnd.zganda.platform.variant-status.v1+json` | What a variant's last run came to: `published`, `unchanged`, `held` or `failed` |
| `application/vnd.zganda.platform.platform-status.v1+json` | When a platform's run last reported |
| `application/vnd.zganda.platform.repro-status.v1+json` | The layers the cold rebuilds did not reproduce, each at its identity, with the paths that differ |

The OCI types themselves are the spec's: a layer is an image manifest
(`application/vnd.oci.image.manifest.v1+json`) with the empty config, and a variant is an image
index (`application/vnd.oci.image.index.v1+json`).

## Layers

A layer's manifest holds its archive as its one blob, titled with the archive's file name
(`org.opencontainers.image.title`), and two annotations:

- `dev.zganda.platform.identity`: the layer's identity, all 64 hex digits;
- `org.opencontainers.image.created`: the layer's source date epoch, so that the same archive
  pushed again has the same digest.

Its tag is `layer-<layer>-<key>-<the first 32 hex digits of the identity>`, for example
`layer-qt-base-windows-x64-release-x86-64-v3-abababababababababababababababab`. Half the identity
leaves headroom within a tag's 128 characters for longer layer names and keys, and the annotation is
what counts: the plan reuses a layer only when the annotation holds an identity that starts with the
tag's digits, and its attestation verifies.

Only a layer built by a planned run is pushed: its record says `"planned": true`, which `build.ts`
writes only when it built against the identity the plan computed (`--identity` and `--probed`) on
a host that passed its checks. A layer built by hand, or an archive whose SHA-256 is not the one
its record names, is refused. The record is attached to the layer as a referrer, with the layer's
`org.opencontainers.image.created`, so that attaching it again yields the same referrer.

## Variants

A variant is an image index whose manifests are its layers, in build order, every layer of
`layersOfVariant` among them: the toolchain, the host's Qt tools (`qt-tools-base`, `qt-tools-rest`)
and the fonts. Each entry is annotated with the layer it is:

- `dev.zganda.platform.layer`: the layer's name;
- `dev.zganda.platform.key`: its key, the platform, the variant or `all`.

The index itself carries:

- `org.opencontainers.image.created`: when its run decided to release it, as RFC 3339;
- `org.opencontainers.image.revision`: the commit of this repository it was built from;
- `org.opencontainers.image.source`: this repository's URL;
- `dev.zganda.platform.variant`: the variant;
- `dev.zganda.platform.run`: the id of the workflow run that decided to release it. Indexes made
  before this annotation existed lack it, and count as older than every index that has it.

A variant's index has two tags:

- `<variant>-<YYYYMMDD>-<run id>`, the day in UTC and the workflow run that pushed it, which never
  moves;
- `<variant>`, which moves to the new index last, once the index is pushed and its attestation
  verifies. Each variant's tag moves alone, whatever the other variants came to, so variants may
  be at different versions.

The variant's SBOMs, CycloneDX and SPDX, are attached to its index as referrers, each with the
index's `org.opencontainers.image.created`.

## Status records

Each record lives under its own tag, an artefact of its media type above whose one file,
`<tag>.json`, holds the record. A newer record moves the tag; older ones stay.
`src/publish/status.ts` reads and writes them, and every one is pushed from `main` alone.

- `variant-status-<variant>`, which each run of the variant on `main` pushes, whatever it came to:
  `{ "variant", "state": "published" | "unchanged" | "held" | "failed", "reason": <text>, "run":
  <run URL>, "at": <RFC 3339>, "passed": <RFC 3339> }`. `passed` is when the variant last
  published or was found unchanged, carried over from the earlier record otherwise, and absent
  while it has never passed. A variant whose tag stays where it is because nothing changed still
  passes, so the tag's age says nothing.
- `platform-status-<platform>`, which each run of the platform's own workflow on `main` pushes at
  its end, also when a job before failed: `{ "platform", "run", "at" }`. A run of the host tools
  alone, as `shared.yml` starts, does not report, so that it cannot hide a platform whose own runs
  have stopped.
- `repro-status`, which the cold rebuild (`cold.yml`) pushes once it has compared at least one
  layer, and each variant's decision reads: `{ "run", "at", "holds": [{ "layer", "key",
  "identity", "paths": [...], "run" }] }`. A hold holds every variant made of that layer at that
  identity, and holds nothing once the layer's identity changes. A cold run that reproduces the
  layer ends its hold, and so does one that compares the same layer and key at another identity;
  a layer it did not compare, or that has nothing stored at its identity, keeps its hold. Before
  the first cold run there is none, which holds nothing. A layer reproduces when its rebuilt
  archive is the stored one byte for byte, but for `media@windows-arm64-*`, whose arm64 COFF
  objects are compared with their `TimeDateStamp` zeroed (`docs/REGISTER.md`, Tolerances).

The stall check (`stall.yml`) fails for each variant that has not passed and each platform that
has not reported within `STALL_HOURS` (`src/publish/stall.ts`), and lists the open holds.

## Publishing

Each layer is pushed as soon as it is built: on `main`, `layer.yml` calls `publish.yml`, which
pushes the layer under its tag with its record attached, attests it, makes sure the record is
found as a build looks for it, and verifies the attestation as a consumer does. A later job, run
or day takes it from there.

GHCR has no referrers API, so oras and the attest action each keep a layer's referrers in one
image index tagged `sha256-<hex>`, which each reads and writes again. The attestation, pushed
seconds after the record, can write an index without the record: the record's manifest stays,
but no build finds it. `ensure-record` therefore looks the record up with `oras discover`, as a
build does, and while it is missing adds the record's entry to the index under that tag and
pushes it, then looks again, a few times with growing waits. Attaching the record again would
not repair it: oras skips pushing a manifest the registry already holds, and the index is
rewritten only when a manifest is pushed. If the record stays missing, the publish job fails and
says so; the layer's tag is already pushed, so builds that need the layer still find it and fail
on the missing record until it is repaired.

Each variant is published alone, at the end of its chain in `variant.yml`. The smoke test runs
against the variant's layers, built in this run or stored before it, and the SBOMs are written
from the layers' records; both only read, so they run on any ref. The other steps run on `main`
only:

1. the decision (`decideVariant` in `src/publish.ts`) reads every layer back from GHCR and
   verifies its attestation. The variant is released only when every layer is stored and
   attested, its smoke test passed, its SBOMs were written, and `repro-status` holds none of its
   layers at the identity it is made of. A variant whose layers are those of its current index is
   unchanged and gets no new index;
2. `publish.yml` pushes the variant's index under its dated tag, with its SBOMs attached, attests
   it, verifies the attestation, and only then moves the `<variant>` tag
   (`src/publish/release.ts`). The failed jobs of an old run can be run again long after its
   decision, so just before the tag moves the release reads `repro-status` and the current index
   again. It refuses an index with a layer now held, and one whose run is older than the current
   index's. The run's id gives the order: it stays the same when a run is run again, and a later
   run has a greater one. To go back to earlier layers on purpose, revert the change on `main`: the
   next run is a later one, and releases them;
3. the variant's status job pushes `variant-status-<variant>`. A variant held or failed fails its
   run there.

Nothing about another variant is considered. A run that built none of a variant's layers, and
finds the variant's current index made of exactly the planned layers with no hold on them,
records the variant as unchanged and skips the smoke test, the SBOMs and the decision
(`src/publish/current.ts`): that index was released only after the same layers passed every step.
A platform's workflow started by hand with `full` skips none of them.

Every read of GHCR needs the package to exist and the job to be logged in to `ghcr.io`; GHCR
refuses to list the tags of a package that does not exist, and the package is created by hand
before the first run on `main`. A run on another branch reads GHCR the same way, to reuse the
published layers, and pushes nothing.

## Provenance

Each layer and each variant's index carries a GitHub build provenance attestation
(`https://slsa.dev/provenance/v1`), signed through Sigstore by the job of `publish.yml` that pushes
it. Each variant's index also carries two SBOM attestations from the same job: the CycloneDX
document under `https://cyclonedx.org/bom`, and the SPDX 3.0.1 document under
`https://spdx.dev/Document/v3`, the in-toto predicate type for SPDX 3. `actions/attest` recognises
only SPDX 2 as an SBOM, so the SPDX document is attested as a custom predicate of that type.

The provenance is verified with the command below. `gh` checks the provenance type when no
`--predicate-type` is given, which is what the platform's own checks rely on; an SBOM attestation
is checked by adding `--predicate-type https://cyclonedx.org/bom` or
`--predicate-type https://spdx.dev/Document/v3`.

```sh
gh attestation verify oci://ghcr.io/jmap-world/zganda-platform@<digest> \
  --repo jmap-world/zganda-platform \
  --signer-workflow jmap-world/zganda-platform/.github/workflows/publish.yml \
  --source-ref refs/heads/main \
  --deny-self-hosted-runners
```

`gh` requires `--repo` or `--owner`. gh matches `--signer-workflow` with any Git ref after the
workflow's path, so `--source-ref` is what refuses an attestation made by `publish.yml` run from
another branch; every attestation the platform relies on is made on `main`.
`--deny-self-hosted-runners` refuses one made on a self-hosted runner, which the platform never
uses. The signer is `publish.yml` because a Sigstore certificate names the workflow file that
defines the signing job, also when another workflow calls that file: the platform workflows,
`platform.yml`, `variant.yml` and `layer.yml` do not appear in it. Every job that pushes or attests
a layer or an index is defined in `publish.yml`, and no job that builds holds the right to push or
sign. A layer is reused only when its attestation verifies on the digest of the manifest read; a
layer that does not verify is built again.
