# Code signing policy

WS Nexus distributes Windows x64 installers and ZIP files through [GitHub Releases](https://github.com/vincent12233/WS-Nexus-Workbench/releases). Versions 0.2.27 and 0.2.28 used a self-signed project certificate. They do not have a publicly trusted publisher. Do not install that certificate as a trusted root.

## Versions 0.2.29, 0.2.30, 0.2.32, 0.2.33, 0.2.35, 0.2.36, 0.2.37, 0.2.38, 0.2.39, 0.2.40, 0.3.1, 0.3.2, 0.3.3, 0.3.4, 0.4.0 and 0.4.1

Windows x64 builds of 0.2.29, 0.2.30, 0.2.32, 0.2.33, 0.2.35, 0.2.36, 0.2.37, 0.2.38, 0.2.39, 0.2.40, 0.3.1, 0.3.2, 0.3.3, 0.3.4, 0.4.0 and 0.4.1 use the original project certificate. The original Windows signing workstation must sign the four project binaries and the installer with the private key matching [ReleaseSigner.cer](../Assets/ReleaseSigner.cer) and request a DigiCert RFC 3161 timestamp for each file. The key stays in the current user's personal certificate store. The same key authorizes the release digests. Windows may display an unknown publisher warning. Keep Windows security protections enabled.

The new exception applies only to 0.4.1. The approved local build must match the clean merged main commit. Verify all five signatures and timestamps, package contents, installation and rollback. Public distribution requires separate approval.

In 0.2.38, 0.2.39, 0.2.40, 0.3.1, 0.3.2, 0.3.3, 0.3.4, 0.4.0 and 0.4.1, the signed application pins the SHA-256 digest of the bundled Nexus.Linked.exe helper. The helper is checked before launch and ships with its corresponding source and licenses. It does not have a separate Authenticode signature.

## Versions after 0.2.30 except 0.2.32, 0.2.33, 0.2.35, 0.2.36, 0.2.37, 0.2.38, 0.2.39, 0.2.40, 0.3.1, 0.3.2, 0.3.3, 0.3.4, 0.4.0 and 0.4.1

All other versions after 0.2.30 require SignPath Foundation approval and verification of every signature. If approval or verification fails, stop the release. Only releases signed by the Foundation may carry this credit.

Free code signing provided by [SignPath.io](https://about.signpath.io/), certificate by [SignPath Foundation](https://signpath.org/)

## Release repository

Version 0.5.0 and later are published from [WS-Nexus-Workbench](https://github.com/vincent12233/WS-Nexus-Workbench). Version 0.4.3 and earlier belong to the original WS-Nexus-Desktop repository. The signed release proof names the repository, and the desktop app and the self-hosted portal reject a proof whose repository does not match the version.

## Responsibilities

- Committer and reviewer — [vincent12233](https://github.com/vincent12233). Changes from other contributors require review, including build scripts and workflow changes.
- Signing approver — [vincent12233](https://github.com/vincent12233). Check the source commit, build origin and requested files before manually approving each request. Multi-factor authentication is required for repository and SignPath access.
- Only builds from this repository's main branch in GitHub Actions qualify. The scope is the WS Nexus executable, Windows and Core assemblies, uninstaller and Setup executable built by this project. Preserve upstream binaries and their signatures.
- Check the timestamp, publisher, product, version and source commit before release. For 0.2.29, 0.2.30, 0.2.32, 0.2.33, 0.2.35, 0.2.36, 0.2.37, 0.2.38, 0.2.39, 0.2.40, 0.3.1, 0.3.2, 0.3.3, 0.3.4, 0.4.0 and 0.4.1 verify the pinned project certificate. For later releases verify the SignPath Foundation publisher and Windows trust chain. Compare installer contents against the ZIP and verify the workstation signature over the release digests before publishing.

See the [release procedure](RELEASE.md) and [privacy policy](PRIVACY.md). Report unexpected signatures via [GitHub Issues](https://github.com/vincent12233/WS-Nexus-Workbench/issues) with the version and SHA-256, omitting customer information and credentials.
