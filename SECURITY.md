# Security Policy

## Reporting a Vulnerability

Since this library is used for web scraping and browser-like HTTP automation, the concept of "vulnerability" can be twofold:

- **Library Code Vulnerabilities (Sandbox Escape, RCE, Memory Leaks):** If you found a way to break out of the Deno sandbox, execute arbitrary code on the user's machine, bypass `OriginPolicy`, or cause a resource/memory leak, email me immediately at visslyxd@gmail.com. Do not create a public Issue!
- **Detection Issues (Anti-bot systems updated):** If Cloudflare or another system starts blocking PhantomCurl requests, this is **not a security vulnerability**. Create a regular Issue with the `anti-detect` label.

## Supported Versions

Only the latest published release is supported. Pre-release `0.x` versions may
change without backward compatibility; security fixes for older pre-releases
are handled case by case.
