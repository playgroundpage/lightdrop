#!/usr/bin/env python3
"""Draws web/qr.svg for the site's address and records it in web/send.js.

Usage: tools/qr.py https://owner.github.io/repo/     (needs: pip install segno)
"""
import pathlib, re, sys
import segno

url = sys.argv[1].rstrip('/') + '/'
web = pathlib.Path(__file__).resolve().parent.parent / 'web'
segno.make(url + '#receive', error='m', micro=False).save(web / 'qr.svg', border=0, scale=4)
js = web / 'send.js'
js.write_text(re.sub(r"const QR_URL = '.*?';", f"const QR_URL = '{url}';", js.read_text()))
print('QR code for', url)
