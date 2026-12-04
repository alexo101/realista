---
name: Property screening service
description: Safety-screening provider limitation and how to handle it.
---

The configured AI integration rejected the dedicated moderation endpoint; the property screening flow uses its image-capable model instead.

**Why:** The dedicated endpoint returned an unsupported-endpoint error, while the configured model accepted text and image checks.

**How to apply:** Treat its decisions as a safety check rather than a guarantee. If changing providers, verify text and image support and keep failures closed rather than silently publishing.
