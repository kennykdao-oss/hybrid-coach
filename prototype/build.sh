#!/bin/sh
# Wraps the artifact source (index.html, no doctype) into a standalone file for local opening.
cd "$(dirname "$0")"
{ printf '<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">\n<style>[hidden]{display:none!important}body{margin:0}</style>\n'; cat index.html; printf '\n</html>\n'; } > HYBRID-prototype.html
echo "built HYBRID-prototype.html"
