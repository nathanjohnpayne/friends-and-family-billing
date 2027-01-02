# Deployment Process

Production artifacts are built in the credential-free GitHub-hosted container in `.github/workflows/build-artifact.yml`. A separate runner attests successful main output. Pull requests publish only build proof, not deployment material. Public Firebase/Logo.dev Actions variables supply real client configuration; production never uses E2E stubs or operator-local ignored config.

From reviewed current main, invoke the trusted entrypoint directly:

```bash
./scripts/deploy-artifact.sh --sha <full-main-revision> --target functions --verify-only
# Only after exact revision/target approval:
./scripts/deploy-artifact.sh --sha <approved-full-main-revision> --target functions
```

Choose exactly one target: `functions`, `hosting`, `firestore:rules`, or `storage`. No default/all target, npm deploy alias or predeploy build is supported. The first #602 rollout is Functions only; later Hosting/rules work retains its own gates.

The adapter verifies repository/revision/workflow provenance, hashes, archive safety, original source and target config before a consuming subprocess reads the fixed 1Password deployer service-account key document once (vault `Firebase`, document `friends-and-family-billing — Firebase Deployer SA Key`); 1Password is the only thing a deploy needs. Only that consumer receives deploy auth and invokes the unchanged pinned canonical helper. It does not inherit caller PATs, preflight exports, cached GAC or startup hooks. The key file stays private outside upload trees and is cleaned.

Functions uploads attested source plus a precomputed manifest. The trusted CLI packages those bytes without importing candidate code or rebuilding locally; Google performs its remote container build afterward. Missing manifests or resolvable SDKs in source ancestors fail closed. See [DEPLOYMENT.md](../../DEPLOYMENT.md) for exact tool pins, public inputs, authentication, artifact format, verification and failure handling. To roll back, including when the archive is no longer available, start at [Rollback](../../DEPLOYMENT.md#rollback). Never use `op-preflight --mode all` as deployment setup.

Artifact schema 4 explicitly includes the four monetary modules alongside the
original five files, is bound to Functions SDK 7.4.1 and requires trigger retries on
`processMailQueue`; the first deploy that turns them on needs an extra command, see
[First deploy with mail retries](../../DEPLOYMENT.md#first-deploy-with-mail-retries).
Retained schema 3 has the same files and SDK with retries off. Retained schema 2 has the
same files and retained schema 1 exactly the original set, both bound to SDK 7.4.0. All remain
byte-bound to their source revision. The extracted monetary-module loading proof
runs only in credential-free build/tests; deploy discovery still forbids candidate
imports. Admission does not activate public writers or clear the #629 release gates.
