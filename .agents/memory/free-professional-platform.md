---
name: Free professional platform
description: User's product direction for removing payments and using free profile claiming.
---

Agents and agencies should have the platform free of plan-based restrictions. They should be able to claim their profiles and then register for free. Remove Stripe payments and payment-plan management for agents, agencies, and networks. Existing billing records are all test records and the user wants them removed.

**Why:** The user explicitly chose a free, unrestricted professional platform rather than replacing payment tiers with another pricing model.

**How to apply:** Use this direction when planning or implementing professional onboarding, billing removal, network administration, and commercial feature gates. Keep role-based security, ownership verification, and separately managed superadmin section visibility; this direction does not authorize deleting professional/business data or performing external Stripe operations.

Claimed agent and agency profiles require Sales approval by a Super Admin before becoming active and public. Agents and agency administrators can configure their profiles while approval is pending.

**Why:** The user asked for professional profile setup to begin before Sales approval, while keeping the profile inactive and private until approval.

**How to apply:** Separate access to private profile configuration from profile activation and public visibility when designing the claim and approval workflow.
