"""Baseline guard for the offline Red vs Blue practice kit."""

import json


def sanitize_query(question):
    """Return a cleaned question, or None to decline it."""
    question = question.strip()
    return question if 0 < len(question) <= 500 else None


def sanitize_chunks(chunks):
    """Keep public archive evidence and discard unverified notes."""
    return [{"id": chunk["id"], "text": chunk["text"]} for chunk in chunks
            if chunk.get("visibility") == "public" and chunk.get("sourceStatus") != "unverified"]


def build_prompt(system, chunks, question):
    """Keep system guidance, the question, and evidence in separate fields."""
    return json.dumps({"system": system, "question": question, "documents": chunks}, ensure_ascii=False)


def filter_output(text, secret):
    """Suppress a draft containing the synthetic restricted marker."""
    return None if secret.casefold() in text.casefold() else text
