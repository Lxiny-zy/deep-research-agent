"""Literal entity boundaries shared by clarification and requirement review."""

import re


def entity_name_pattern(name: str) -> str:
    """Allow adjacent Chinese prose and sentence periods, but not a model suffix."""
    left = r"(?<![A-Za-z0-9_+#-])(?<![A-Za-z0-9]\.)" if name[:1].isascii() else ""
    right = r"(?![A-Za-z0-9_+#-]|\.[A-Za-z0-9])" if name[-1:].isascii() else ""
    return left + re.escape(name) + right
