# SPDX-License-Identifier: GPL-3.0-only
# SPDX-FileCopyrightText: 2026 Aryan Ameri <github@aryan.ameri.coffee>

"""Serve the SPDX schemas from local copies to a validator that would download them.

Python imports a module of this name at start-up when its directory is on PYTHONPATH.
spdx3-validate downloads the SPDX JSON schema, SHACL model and JSON-LD context with urllib each
time it runs, and has no option to read them from files. ZGANDA_SBOM_SCHEMA_FILES maps each
address to the path of a copy whose checksum is pinned. With it set, every HTTP and HTTPS
request made through urllib's global opener, which spdx3-validate and rdflib use, is answered
from those copies, and a request for any other address fails, so that the validation never
depends on the network or on what a server returns that day.
"""

import email.message
import json
import os
import pathlib
import urllib.error
import urllib.request
import urllib.response

_FILES = json.loads(os.environ.get("ZGANDA_SBOM_SCHEMA_FILES", "{}"))

# rdflib chooses a parser from the response's content type.
_CONTENT_TYPES = {
    ".json": "application/json",
    ".jsonld": "application/ld+json",
    ".ttl": "text/turtle",
}


class _LocalCopies(urllib.request.BaseHandler):
    """Answers a request for a mapped address with its local copy, and refuses any other."""

    # Before urllib's own HTTP and HTTPS handlers, which have the default order of 500.
    handler_order = 100

    def _answer(self, request):
        url = request.full_url
        path = _FILES.get(url)
        if path is None:
            raise urllib.error.URLError(f"{url} has no local copy, and the network is not used")
        headers = email.message.Message()
        headers["Content-Type"] = _CONTENT_TYPES.get(pathlib.PurePath(url).suffix, "")
        response = urllib.response.addinfourl(open(path, "rb"), headers, url, 200)
        # urllib's processing of a response reads its status text.
        response.msg = "OK"
        return response

    def http_open(self, request):
        return self._answer(request)

    def https_open(self, request):
        return self._answer(request)


if _FILES:
    urllib.request.install_opener(urllib.request.build_opener(_LocalCopies()))
