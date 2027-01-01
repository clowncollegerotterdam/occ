# Security

## Report a problem

Use **Security > Report a vulnerability** in this repository.

## Design

The page is static and has no accounts, cookies, or third-party scripts. The collector treats
everything that it downloads as untrusted.

| Risk | Control | Reference |
| --- | --- | --- |
| Script injection through a source | Text is inserted as text. The content security policy allows only this site's scripts and requires Trusted Types. | CWE-79, ASVS 5.0 V1 and V3 |
| Unsafe links | Only HTTPS links are rendered, with `noopener noreferrer`. | CWE-601, CWE-1022 |
| Requests to unintended hosts | The collector allows listed HTTPS hosts only, and checks every redirect. | CWE-918 |
| Very large or slow responses | Limits on size, time, redirects, and number of requests. | CWE-400, CWE-770 |
| Tampered data | No public proxies or archives. Sources are read directly over TLS. | CWE-345 |
| A failure that looks like "all clear" | Unknown pages are errors, and the page shows failed sources. | CWE-636, CWE-754 |
| Stolen workflow token | Least privilege per job, no third-party actions or packages, and no stored credentials. | CWE-250, CWE-829 |
| Personal data | No author names or review texts are published. Measured homes are shown by town only. Postcodes and towns are looked up in a bundled table, so they never leave the browser. | CWE-359, ASVS 5.0 V14 |

GitHub Pages doesn't support custom response headers, so the policy is in a `<meta>` element.
That element can't set `frame-ancestors`, but the page has no actions that clickjacking could abuse.

## Accessibility

The page aims for WCAG 2.2 level AA. Check changes with [axe-core](https://github.com/dequelabs/axe-core)
in the light and the dark theme, and use the page with only a keyboard.
