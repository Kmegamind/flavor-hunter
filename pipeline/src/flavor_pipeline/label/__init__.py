"""LLM labelling of catalog fields behind human spot-check gates (#96, #431).

dietary  shellfish, egg and soy statuses (AC-11-15): `python -m flavor_pipeline.label status | draft`
claude   Claude labels of all 13 rules for the relabel-era dishes (AC-11-107 to AC-11-111), no API call:
         `python -m flavor_pipeline.label claude-inputs | claude-sheet | claude-status`
"""
