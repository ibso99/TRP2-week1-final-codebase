def format_duration(seconds: int) -> str:
    """Return a duration in minute:second form."""
    minutes, remainder = divmod(seconds, 60)
    return f"{minutes}:{remainder}"
