"""Match our catalog dishes to external references: Wikidata (primary) and WorldCuisines (secondary).

Port of analysis/worldcuisines_overlap/match.py and analysis/wikidata_overlap/match_wd.py (method and manual
precision checks: docs/research/2026-12-17-wikidata-overlap.md). Results are candidates only: they never change a
catalog value (AC-11-06).
"""

from flavor_pipeline.match.tiers import (
    CANDIDATE_COLUMNS,
    COUNTED_TIERS,
    MATCHER_VERSION,
    TIERS,
    Ref,
    build_candidates,
    is_counted,
    match,
)

__all__ = ["CANDIDATE_COLUMNS", "COUNTED_TIERS", "MATCHER_VERSION", "TIERS", "Ref", "build_candidates",
           "is_counted", "match"]
