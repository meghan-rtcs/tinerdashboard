---
name: Property count integrity
description: How gained/lost vs totals must be presented, and the active-only property guard.
---

# Gained / Lost vs totals — basis and reconciliation

Gained and Lost are PROPERTY counts over independent, overlapping rolling
windows (Gained = management_start_date within last 90 days; Lost =
management_end_date from 30 days ago to 60 days ahead). The totals are
point-in-time: Properties Managed (active property count) and Total Units
Managed (units). These bases differ (property-count-over-window vs
point-in-time count) so gained − lost does NOT net to any total.

**Rule:** never present gained/lost as a net change that sums to the totals.
Keep property-count rows and unit-count rows visually separate, label the
window on each, and keep the callout explaining they are churn signals.
**Why:** a prior integrity concern was that "+gained / −lost / total" read
like an arithmetic that reconciles, but it cannot — mixing property vs unit
basis and non-shared window endpoints.

# Active-only property guard

Hidden/closed properties must be excluded EVERYWHERE (portfolios, totals,
addresses, every card, drill-down, AND trend series — including the "all"
portfolio). Use a denylist on `visibility` (inactive/hidden/closed/archived/
deleted), NOT an allowlist — an allowlist silently drops a valid property with
blank visibility.

**Key trap:** leaving a hidden property out of the portfolio index only makes
its rows "ungrouped", it does NOT exclude them. You must filter report rows
against a set of hidden property_ids (normalized to String) BEFORE portfolio
matching. Both the snapshot compute path and the trend compute path need this
guard independently. **Why:** all live data is visibility=Active, so this is
defensive/no-op today and easy to under-implement (a reviewer caught the trend
path missing the guard).

# Non-rev exclusion (unit_directory `rentable`)

unit_directory's `rentable` field marks non-revenue units ("No"). A property
whose units are ALL non-rev is a non-rev property and is excluded from every
metric by unioning its property_id into the same hidden-property-id set (one
guard, not a second filter). Non-rev units on mixed properties are dropped from
the unit base only. **How to apply:** build the audit list (names/portfolios)
BEFORE filtering the raw bases, and surface exclusions on a drillable audit
card — the user wants exclusions visible/auditable, never silent.
**Why:** user directive (Jul 2026); live data has 2 such properties
(Corporate + one Truckee house), both single-unit.
