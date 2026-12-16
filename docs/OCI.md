# The platform in GHCR

Every artefact of the platform is pushed with oras to one repository,
`ghcr.io/jmap-world/zganda-platform`, as an OCI artefact. `src/oci.ts` holds every name this page
lists. Nothing is ever deleted and no tag is ever removed, so every digest an application's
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
| `application/vnd.zganda.platform.repro-status.v1+json` | The weekly cold rebuild's verdict: `clear`, or `hold` with the paths that differ |
| `application/vnd.zganda.platform.nightly-status.v1+json` | The last nightly's outcome: `published`, `unchanged` or `held` |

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
`layer-qt-base-linux-x64-release-x86-64-v3-abababababababababababababababab`. Half the identity
leaves headroom within a tag's 128 characters for longer layer names and keys, and the annotation
is what counts: the plan reuses a layer only when the annotation holds an identity that starts with the
tag's digits, and its attestation verifies.

Only a layer built by a planned run is pushed: its record says `"planned": true`, which `build.ts`
writes only when it built against the identity the plan computed (`--identity` and `--probed`) on
a host that passed its checks. A layer built by hand, or an archive whose SHA-256 is not the one
its record names, is refused. The record is attached to the layer as a referrer.

## Variants

A variant is an image index whose manifests are its layers, in build order, every layer of
`layersOfVariant` among them: the toolchain, the host's Qt tools (`qt-tools-base`,
`qt-tools-rest`), the fonts and, on Linux, the dictionaries. Each entry is annotated with the
layer it is:

- `dev.zganda.platform.layer`: the layer's name;
- `dev.zganda.platform.key`: its key, the platform, the variant or `all`.

The index itself carries:

- `org.opencontainers.image.created`: when the nightly built it, as RFC 3339;
- `org.opencontainers.image.revision`: the commit of this repository it was built from;
- `org.opencontainers.image.source`: this repository's URL;
- `dev.zganda.platform.variant`: the variant.

A variant's index has two tags:

- `<variant>-<YYYYMMDD>-<run id>`, the day in UTC and the workflow run that pushed it, which never
  moves;
- `<variant>`, which the nightly moves to the new index once every variant has passed.

The variant's SBOMs, CycloneDX and SPDX, are attached to its index as referrers.

## Status records

Two records live under their own tags, each an artefact of its media type above whose one file,
`<tag>.json`, holds the record. A newer record moves the tag; older ones stay. `src/publish/status.ts`
reads and writes both.

- `repro-status`, which the weekly cold rebuild (`cold.yml`) pushes and the nightly reads:
  `{ "state": "clear" | "hold", "run": <run URL>, "differing": [{ "layer", "key", "paths": [...] }] }`.
  While it is `hold`, no nightly publishes. Before the first cold run there is none, which holds
  nothing. A layer reproduces when its rebuilt archive is the published one byte for byte, but
  for `media@windows-arm64-*`, whose arm64 COFF objects are compared with their `TimeDateStamp`
  zeroed (`docs/REGISTER.md`, Tolerances).
- `nightly-status`, which every nightly pushes, also when nothing changed, and the stall check
  (`stall.yml`) reads: `{ "state": "published" | "unchanged" | "held", "run": <run URL>, "at":
  <RFC 3339>, "reason": <text> }`. The stall check fails when it is older than 36 hours or
  `held`: the variants' tags do not move on a night that changed nothing, so their age says
  nothing.

## The nightly

`nightly.yml` builds, through `build.yml`, every layer whose identity has no verified artefact in
GHCR, and runs the smoke test on every variant, against this run's artifacts and the published
layers. The smoke test only reads, so it runs on any ref. The other steps run on `main` only:

1. pushes each layer built, attests it and verifies the attestation;
2. writes each variant's SBOMs from its layers' records;
3. decides (`decidePublish` in `src/publish.ts`): every variant of every platform not in
   `blocked.toml` must have built, passed its smoke test, had its SBOMs written and every layer
   attested, and `repro-status` must not hold; otherwise nothing is published. A variant whose
   layers are those of its current index is unchanged and gets no new index;
4. pushes each changed variant's index under its dated tag, with its SBOMs attached, attests and
   verifies it, and only once every one is pushed moves each `<variant>` tag;
5. pushes `nightly-status`. A held night fails its run.

The tags move one after another: GHCR has no way to move several at once. When a publish or tag
step fails, the night is held and its reason points at the run, which names the step. The tags
move only once every index is pushed, so a failed publish step moves none. A variant whose tag
did move reads as unchanged the next night, which completes the set.

Every read of GHCR needs the package to exist and the job to be logged in to `ghcr.io`; GHCR
refuses to list the tags of a package that does not exist, and the package is created by hand
before the first nightly. A pull request's `build.yml` reads GHCR the same way, to reuse the
published layers, and pushes nothing.

## Provenance

Each layer and each variant's index carries a GitHub build provenance attestation
(`https://slsa.dev/provenance/v1`), signed through Sigstore by the job of `nightly.yml` that pushes
it. Each variant's index also carries two SBOM attestations from the same job: the CycloneDX
document under `https://cyclonedx.org/bom`, and the SPDX 3.0.1 document under
`https://spdx.dev/Document/v3`, the in-toto predicate type for SPDX 3. `actions/attest` recognises
only SPDX 2 as an SBOM, so the SPDX document is attested as a custom predicate of that type.

The provenance is verified with the command below. `gh` checks the provenance type when no
`--predicate-type` is given, which is what the plan and the nightly rely on; an SBOM attestation is
checked by adding `--predicate-type https://cyclonedx.org/bom` or
`--predicate-type https://spdx.dev/Document/v3`.

```sh
gh attestation verify oci://ghcr.io/jmap-world/zganda-platform@<digest> \
  --repo jmap-world/zganda-platform \
  --signer-workflow jmap-world/zganda-platform/.github/workflows/nightly.yml \
  --source-ref refs/heads/main \
  --deny-self-hosted-runners
```

`gh` requires `--repo` or `--owner`. gh matches `--signer-workflow` with any Git ref after the
workflow's path, so `--source-ref` is what refuses an attestation made by `nightly.yml` run from
another branch; every attestation the platform relies on is made on `main`.
`--deny-self-hosted-runners` refuses one made on a self-hosted runner, which the platform never
uses. The signer is `nightly.yml` because a Sigstore certificate
names the workflow file that defines the signing job, and the job that pushes and attests is
defined in `nightly.yml` itself, not in a reusable workflow. The plan reuses a published layer
only when its attestation verifies on the digest of the manifest it read; a layer that does not
verify is built again.
