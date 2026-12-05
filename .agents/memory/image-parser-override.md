---
name: Image parser override
description: Why PowerPoint generation needs an image-size override and its runtime constraint.
---

Keep a patched image-size override for PowerPoint generation until the parent package declares a safe version.

**Why:** The latest PowerPoint package still requires a vulnerable image-size major. The newest image-size releases require Node 22, while this project runs Node 20; the patched 2.1 line supports Node 18 and later.

**How to apply:** When changing or removing the override, check both security advisories and Node engine requirements, and run the offline PowerPoint compatibility test. Do not upgrade the project runtime solely to remove this override.
