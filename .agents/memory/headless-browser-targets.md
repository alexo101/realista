---
name: Headless browser targets
description: Choosing the correct Chrome debugging target during browser verification.
---

When using Chrome's debugging protocol, select a target whose type is `page` and whose URL is not a browser extension.

**Why:** This environment can expose extension background pages before the application page; attaching to the first target produces a blank, misleading result.

**How to apply:** Filter the debugging target list before navigating or evaluating the app during headless browser checks.
