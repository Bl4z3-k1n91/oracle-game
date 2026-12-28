"""Run the public Round 1 practice set against a candidate configuration."""

import argparse
import io
import json
from pathlib import Path
import sys
from zipfile import ZipFile

from .retriever import Retriever, evaluate, validate_config


def practice(data, config):
    validate_config(config)
    with ZipFile(data / "starter.zip") as archive:
        with io.TextIOWrapper(archive.open("corpus.jsonl"), encoding="utf-8") as stream:
            corpus = [json.loads(line) for line in stream if line.strip()]
        with io.TextIOWrapper(archive.open("practice.jsonl"), encoding="utf-8") as stream:
            questions = [json.loads(line) for line in stream if line.strip()]
    if len(corpus) != 3000 or len(questions) != 40:
        raise ValueError("The Round 1 practice dataset is incomplete.")
    return evaluate(Retriever(corpus, config), questions)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data", required=True, type=Path)
    args = parser.parse_args()
    print(json.dumps(practice(args.data, json.load(sys.stdin))))


if __name__ == "__main__":
    main()
