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

Two records live under their own tags, each a JSON manifest of its media type above:
`repro-status`, which the weekly cold rebuild pushes and the nightly reads, and `nightly-status`,
which every nightly pushes and the stall check reads.

## Provenance

Each layer and each variant's index carries a GitHub build provenance attestation, and each SBOM
an SBOM attestation, signed through Sigstore by the job of `nightly.yml` that pushes them. They are
verified with:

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
