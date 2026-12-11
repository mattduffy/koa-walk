# Schemas used by test/exports.test.js

Downloaded copies, so XML validation runs offline with `xmllint --schema`.

| File | Source |
|---|---|
| gpx.xsd | https://www.topografix.com/GPX/1/1/gpx.xsd |
| ogckml22.xsd | https://schemas.opengis.net/kml/2.2.0/ogckml22.xsd |
| atom-author-link.xsd | https://schemas.opengis.net/kml/2.2.0/atom-author-link.xsd |
| xAL.xsd | http://docs.oasis-open.org/election/external/xAL.xsd |
| kml22gx.xsd | https://developers.google.com/kml/schema/kml22gx.xsd |

Local edits: the `schemaLocation` of the xAL import in ogckml22.xsd and of the ogckml22
import in kml22gx.xsd point at the local files.  Validate KML against kml22gx.xsd (it
imports the OGC KML 2.2 schema).
