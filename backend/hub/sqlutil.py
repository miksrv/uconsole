"""SQL text helpers shared by the stores."""


def like(text: str) -> str:
    """A LIKE pattern for "contains this text" as the user typed it. Use with ESCAPE '\\' in the query:
    a % or _ in the text then stands for itself, not for "anything"."""
    return '%' + text.replace('\\', '\\\\').replace('%', '\\%').replace('_', '\\_') + '%'
