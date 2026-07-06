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

# Active-only property guard (single source of truth)

`isActiveProperty` / `activeProperties` / `buildHiddenPropertyIdSet` in
api.jsx are THE guard. Denylist: inactive|hidden|closed|archived|deleted
(NOT an allowlist — avoids silently dropping a valid property with blank
visibility). Every property path uses it: transformPortfolios,
buildPropertyPortfolioIndex, transformProperties/Rows, AddressesSection, and
computeViewForPortfolio drops rows whose property_id is hidden BEFORE
portfolio matching (so hidden units can't leak into any card/KPI/drill-down).
**Why:** merely leaving a hidden property out of the portfolio index would
only make its rows "ungrouped", not exclude them — must filter by a hidden-id
set. All live data is visibility=Active, so this is defensive (no-op today).
