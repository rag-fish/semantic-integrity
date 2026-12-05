# ADR-0006: Page-type detection

- **Status:** Accepted
- **Date:** 2026-12-05
- **Amends:** the known limitation recorded in ADR-0003

## Context

ADR-0003 recorded that product-centric weighting under-scores non-product
pages. An article can never earn the `Product` schema points, the Product
name-consistency points or the Offer points. It loses up to 25 of 97 points
for being the wrong kind of page rather than for being a worse page.

## Decision

1. A pure, **heuristic** detector classifies a page as `product`, `article`,
   `docs`, `category` or `other`. It uses, in order: JSON-LD `@type`,
   `og:type`, then URL path patterns. It returns the type and the signals
   that decided it.
2. Analyzers receive the page type and swap **only the type-specific checks**.
   The scorer's summation logic does not change:

   | Check | product | article | docs | category | other |
   |---|---|---|---|---|---|
   | Primary entity schema (10) | `Product` | `Article`/`NewsArticle`/`BlogPosting` | `TechArticle`/`Article`/`WebPage` | `CollectionPage`/`ItemList` | any typed entity with a `name` |
   | Name consistency (10) | `Product.name` | `headline` | `headline` or `name` | dropped | dropped |
   | Commercial/date claim (5) | `offers` present | `datePublished` present | dropped | dropped | dropped |

   A dropped check is removed from `possible`, not scored as zero. Budgets
   stay fixed per page type, so a score can still be explained point by
   point.
3. The detected type and its signals appear in the report, labeled
   "heuristic".

## Consequences

- Articles and docs are scored on what they should have, not what a product
  should have.
- A misclassified page is scored against the wrong rubric. The signals are
  printed so a reader can spot this, and JSON-LD `@type` (the site's own
  statement) takes priority over URL guesses.
- Dropping checks for `other` raises the ceiling for pages with no semantic
  signals at all. They still fail the JSON-LD and primary-entity checks, so
  marking up nothing does not beat marking up honestly.

## Addendum A (0.2.1): ProductGroup, and the page URL in offline audits

**ProductGroup.** Variant storefronts declare a `ProductGroup` whose sizes
or colors are `Product` variants, nested under `hasVariant` or listed at
the top level with `isVariantOf`. Before, such a page had no `Product` at
the top level, so it fell through to `other`. With three or more variant
`Product` nodes at the top level, it was read as a category listing.

Now:

- `ProductGroup` decides `product`;
- `Product` nodes with `isVariantOf` do not count toward the listing rule;
- the group is the primary entity;
- integrity reads its name and the offers of the group and its variants;
- parity compares the variants' offers.

**Page URL offline.** `--file` and `--stdin` have no fetched URL. Without
`--url` (or a `--base-url` mapping), the page's own absolute
`<link rel="canonical">` is used, so URL-path signals see
`/products/…` instead of `http://localhost/<file>`. The report states the
source in an advisory. If there is no absolute canonical, it says the
`localhost` default was used.

## Addendum B (0.2.1): provenance on product pages

The integrity rubric awarded provenance only for an `Organization` node, an
`author` or a `publisher`. A brand's own product page often declares none
of these: who stands behind the product is its `brand`, and who sells it is
the offer's `seller`. Several well-marked-up pages failed provenance for
that reason alone.

**Decision.** Rubric change for `product` pages only. Provenance is also
satisfied by:

- `Product.brand` (or the ProductGroup's brand) that is a `Brand` or
  `Organization` node with a non-empty `name`; or
- an offer's `seller` that is an `Organization` or `Person` with a name.

A bare brand string does not count, since it identifies no entity. Article,
docs, category and other pages keep the stricter rule: a brand does not
author an article. The passing finding names which signal satisfied the
check.
