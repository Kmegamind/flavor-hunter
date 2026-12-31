import sys

# #431: the Claude label commands (claude-inputs, claude-sheet, claude-status) never import the DeepSeek path
if len(sys.argv) > 1 and sys.argv[1].startswith("claude-"):
    from flavor_pipeline.label.claude import main
else:
    from flavor_pipeline.label.dietary import main

sys.exit(main())
