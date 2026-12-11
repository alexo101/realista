---
name: Express authorization matching
description: Avoid URL variants bypassing centralized access checks.
---

Authorization guards must cover every URL that Express can route, including case variants, trailing slashes, and malformed path identifiers.

**Why:** Express defaults to case-insensitive, non-strict routing, and handlers using `parseInt` accept prefixes such as `123x`; stricter standalone guard patterns can accidentally bypass access checks.

**How to apply:** Prefer attaching authorization directly to routes. If a centralized guard classifies paths, match the router's semantics, strictly validate numeric identifiers, and test case, trailing-slash, and malformed-ID variants.
