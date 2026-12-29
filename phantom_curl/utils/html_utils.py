"""Pure HTML post-processing helpers shared by ``Page`` and ``AsyncPage``."""

from __future__ import annotations

import html as html_lib
import re
from typing import Optional
from urllib.parse import urljoin, urlsplit


def prepare_saved_html(
    markup: str,
    page_url: Optional[str],
    *,
    inject_base: bool = True,
) -> str:
    """Optionally inject or resolve a ``<base href="...">`` tag for local HTML snapshots."""
    if not inject_base or not page_url:
        return markup

    existing_base = re.search(
        r'(<base\b[^>]*?\bhref\s*=\s*)(["\'])([^"\']*)\2',
        markup,
        flags=re.IGNORECASE,
    )
    if existing_base is not None:
        existing_href = html_lib.unescape(existing_base.group(3))
        if not urlsplit(existing_href).scheme:
            resolved = html_lib.escape(urljoin(page_url, existing_href), quote=True)
            quote_char = existing_base.group(2)
            return (
                markup[: existing_base.start()]
                + f"{existing_base.group(1)}{quote_char}{resolved}{quote_char}"
                + markup[existing_base.end() :]
            )
        return markup

    if not re.search(r"<base\b", markup, flags=re.IGNORECASE):
        escaped_url = html_lib.escape(page_url, quote=True)
        base_tag = f'<base href="{escaped_url}">'
        updated, count = re.subn(
            r"(<head\b[^>]*>)",
            lambda match: f"{match.group(1)}{base_tag}",
            markup,
            count=1,
            flags=re.IGNORECASE,
        )
        return updated if count else f"{base_tag}\n{markup}"

    return markup
