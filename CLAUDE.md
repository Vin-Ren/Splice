## MANDATORY: Use Gortex MCP Tools

This repo is indexed by Gortex. All code navigation and editing MUST go through Gortex tools — not Read/Grep/Glob/Edit/Write on indexed source files. PreToolUse hooks enforce this and will block violations.

| Task                       | Use this tool                                  |
| -------------------------- | ---------------------------------------------- |
| Find a symbol by name      | `search_symbols`                               |
| Read one function/method   | `get_symbol_source`                            |
| Understand a file          | `get_file_summary` or `get_editing_context`    |
| Find all references        | `find_usages`                                  |
| Find callers               | `get_callers` / `get_call_chain`               |
| Explore the repo surface   | `get_repo_outline`                             |
| Start any task             | `smart_context` first, then `surface_memories` |
| Edit a symbol              | `edit_symbol`                                  |
| Edit a file                | `edit_file` (Gortex MCP)                       |
| Write a new file           | `write_file` (Gortex MCP)                      |
| Rename across the codebase | `rename_symbol`                                |
| Multi-file edits           | `batch_edit`                                   |
