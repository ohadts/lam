# Asset manifest

<!-- Generated from the schema asset.v1.json by `pnpm generate`. Do not edit. -->

Every field of `*.lam.yaml`. Start with [Writing assets](../custom-assets.md).

## `apiVersion`

| Field | Value | Default or required | Meaning |
| --- | --- | --- | --- |
| `apiVersion` | `"lam.dev/v1"` | yes | Version of this file format |

## `kind`

| Field | Value | Default or required | Meaning |
| --- | --- | --- | --- |
| `kind` | `"Asset"` | yes | Always Asset |

## `metadata`

| Field | Value | Default or required | Meaning |
| --- | --- | --- | --- |
| `metadata` | map | yes | Who and what this asset is |
| `metadata.name` | string | yes | Name it is installed by |
| `metadata.version` | string | yes | Version of the asset itself, not of the software in it |
| `metadata.title` | string |  | Name for people |
| `metadata.description` | string |  | One sentence about what it is for |
| `metadata.tags` | list of string |  | Words lamctl search finds it by |
| `metadata.homepage` | string |  | Where to read more |
| `metadata.license` | string |  | Licence of the software it runs |
| `metadata.maintainers` | list of string |  | Whom to ask |

## `spec.versionParam`

| Field | Value | Default or required | Meaning |
| --- | --- | --- | --- |
| `spec.versionParam` | string |  | The parameter that postgres@16 sets |

## `spec.platforms`

| Field | Value | Default or required | Meaning |
| --- | --- | --- | --- |
| `spec.platforms` | list of string |  | Where its images run, such as linux/amd64 |

## `spec.eula`

| Field | Value | Default or required | Meaning |
| --- | --- | --- | --- |
| `spec.eula` | map |  | A licence people have to accept first |
| `spec.eula.id` | string | yes | Name of the licence, as in LAM_ACCEPT_EULA |
| `spec.eula.url` | string | yes | Where to read it |
| `spec.eula.text` | string | yes | What people are asked to accept |

## `spec.dockerMemory`

| Field | Value | Default or required | Meaning |
| --- | --- | --- | --- |
| `spec.dockerMemory` | string |  | Memory Docker should have for this asset |

## `spec.parameters`

| Field | Value | Default or required | Meaning |
| --- | --- | --- | --- |
| `spec.parameters` | map of [Parameter](#parameter) |  | What users can set under with: |

## `spec.requires`

| Field | Value | Default or required | Meaning |
| --- | --- | --- | --- |
| `spec.requires` | list of map |  | Other assets this one needs |
| `spec.requires[].as` | string | yes | Name to use in expressions |
| `spec.requires[].asset` | string | yes | Reference to the asset |
| `spec.requires[].autoInstall` | boolean | `false` | Bring a private instance when the project has none |

## `spec.services`

| Field | Value | Default or required | Meaning |
| --- | --- | --- | --- |
| `spec.services` | map | yes | The containers |
| `spec.services.<name>.image` | string | yes | Image with a fixed tag |
| `spec.services.<name>.allowLatest` | boolean | `false` | Allow an untagged or `latest` image |
| `spec.services.<name>.env` | map of string or number or boolean |  | Variables of the container |
| `spec.services.<name>.command` | list of string |  | Overrides the image command when not empty |
| `spec.services.<name>.ports` | list of map |  | Ports to publish on the host |
| `spec.services.<name>.ports[].name` | string | yes | Name to use in expressions and under ports: |
| `spec.services.<name>.ports[].container` | integer (1 to 65535) | yes | Port the program listens on |
| `spec.services.<name>.ports[].internal` | integer (1 to 65535) |  | Port other containers use, when it differs from the one behind the host port |
| `spec.services.<name>.ports[].preferredHost` | integer (1 to 65535) |  | Host port to use when it is free |
| `spec.services.<name>.ports[].protocol` | `tcp`, `udp` | `"tcp"` | Transport |
| `spec.services.<name>.volumes` | list of map |  | Folders whose content survives the container |
| `spec.services.<name>.volumes[].name` | string | yes | Name, unique in the asset |
| `spec.services.<name>.volumes[].path` | string | yes | Folder in the container |
| `spec.services.<name>.files` | list of map |  | Files to place in the container, read-only; each with source, template, generated or openapi |
| `spec.services.<name>.files[].target` | string | yes | Path in the container |
| `spec.services.<name>.files[].source` | string |  | Copy of a file of the asset |
| `spec.services.<name>.files[].template` | string |  | Text with &#123;&#123;expressions}} |
| `spec.services.<name>.files[].generated` | string |  | Path of a file the generator returns |
| `spec.services.<name>.files[].openapi` | map |  | Folder with an API description as openapi.json, and everything it refers to |
| `spec.services.<name>.files[].openapi.document` | string | yes | Parameter with the path or URL of the description |
| `spec.services.<name>.files[].openapi.validateRequests` | string |  | Boolean parameter; false removes what requests are checked against |
| `spec.services.<name>.mounts` | list of map |  | Files and folders of the project, read-only |
| `spec.services.<name>.mounts[].source` | string | yes | Path relative to lam.yaml |
| `spec.services.<name>.mounts[].target` | string | yes | Path in the container |
| `spec.services.<name>.mounts[].create` | boolean | `false` | Create an empty folder when it is missing |
| `spec.services.<name>.readiness` | map |  | How to find out that the service can be used: one check, or several under allOf |
| `spec.services.<name>.readiness.exec` | list of string |  | A command in the container that ends with 0 |
| `spec.services.<name>.readiness.tcp` | map |  | A port accepts connections |
| `spec.services.<name>.readiness.tcp.port` | string | yes | Name of the port |
| `spec.services.<name>.readiness.http` | map |  | A request gets the expected answer |
| `spec.services.<name>.readiness.http.port` | string | yes | Name of the port |
| `spec.services.<name>.readiness.http.path` | string | `"/"` | Path with query |
| `spec.services.<name>.readiness.http.expectStatus` | integer (100 to 599) | `200` | Status that counts as success |
| `spec.services.<name>.readiness.log` | map |  | A line of the log matches |
| `spec.services.<name>.readiness.log.pattern` | string | yes | Regular expression |
| `spec.services.<name>.readiness.allOf` | list of map |  | Checks that all have to pass |
| `spec.services.<name>.readiness.allOf[].exec` | list of string |  | A command in the container that ends with 0 |
| `spec.services.<name>.readiness.allOf[].tcp` | map |  | A port accepts connections |
| `spec.services.<name>.readiness.allOf[].tcp.port` | string | yes | Name of the port |
| `spec.services.<name>.readiness.allOf[].http` | map |  | A request gets the expected answer |
| `spec.services.<name>.readiness.allOf[].http.port` | string | yes | Name of the port |
| `spec.services.<name>.readiness.allOf[].http.path` | string | `"/"` | Path with query |
| `spec.services.<name>.readiness.allOf[].http.expectStatus` | integer (100 to 599) | `200` | Status that counts as success |
| `spec.services.<name>.readiness.allOf[].log` | map |  | A line of the log matches |
| `spec.services.<name>.readiness.allOf[].log.pattern` | string | yes | Regular expression |
| `spec.services.<name>.readiness.interval` | string | `"1s"` | Time between two checks |
| `spec.services.<name>.readiness.timeout` | string | `"3s"` | Time one check may take |
| `spec.services.<name>.readiness.retries` | integer | `60` | Failed checks until lamctl up gives up |
| `spec.services.<name>.readiness.startPeriod` | string | `"0s"` | Time at the start in which failures do not count |
| `spec.services.<name>.resources` | map |  | Limits of the container |
| `spec.services.<name>.resources.memory` | string |  | Memory the container may use, such as 512m |
| `spec.services.<name>.dependsOn` | list of string |  | Services that have to be ready first |

## `spec.outputs`

| Field | Value | Default or required | Meaning |
| --- | --- | --- | --- |
| `spec.outputs` | map |  | What others can use, such as addresses and credentials |
| `spec.outputs.<name>.value` | string or number or boolean | yes | The value, usually with expressions |
| `spec.outputs.<name>.secret` | boolean | `false` | Hide the value wherever lamctl shows it |
| `spec.outputs.<name>.description` | string |  | One sentence for lamctl info |

## `spec.exports`

| Field | Value | Default or required | Meaning |
| --- | --- | --- | --- |
| `spec.exports` | map |  | Files in a container that `lamctl outputs &lt;instance> &lt;name>` copies to this machine |
| `spec.exports.<name>.service` | string | yes | Service that has the file |
| `spec.exports.<name>.path` | string | yes | Path in the container |
| `spec.exports.<name>.description` | string |  | One sentence for lamctl info |

## `spec.env`

| Field | Value | Default or required | Meaning |
| --- | --- | --- | --- |
| `spec.env` | map |  | Variables the application gets, by format |
| `spec.env.common` | map of string or number or boolean |  | In every format that has no block of its own |
| `spec.env.dotenv` | map of string or number or boolean |  | In dotenv files and lamctl run |
| `spec.env.shell` | map of string or number or boolean |  | For lamctl env --format shell |
| `spec.env.json` | map of string or number or boolean |  | In JSON |
| `spec.env.spring` | map of string or number or boolean |  | Properties for Spring Boot |
| `spec.env.dotnet` | map of string or number or boolean |  | Settings for .NET |

## `spec.shell`

| Field | Value | Default or required | Meaning |
| --- | --- | --- | --- |
| `spec.shell` | map or null |  | What lamctl shell runs |
| `spec.shell.service` | string | yes | Service to run it in |
| `spec.shell.command` | list of string | yes | Program with arguments |

## `spec.ui`

| Field | Value | Default or required | Meaning |
| --- | --- | --- | --- |
| `spec.ui` | map or null |  | What lamctl open shows |
| `spec.ui.service` | string | yes | Service with the page |
| `spec.ui.port` | string | yes | Name of the port |
| `spec.ui.path` | string | `"/"` | Path of the page |

## `spec.data`

| Field | Value | Default or required | Meaning |
| --- | --- | --- | --- |
| `spec.data` | map |  | Initial data and snapshots |
| `spec.data.seed` | map |  | How to load initial data |
| `spec.data.seed.accepts` | map | yes | Kinds of sources, by the name used under seed: |
| `spec.data.seed.accepts.<name>.kind` | `file`, `directory` | yes | A file or a folder |
| `spec.data.seed.accepts.<name>.glob` | string |  | Names that count in a folder, such as *.sql |
| `spec.data.seed.run` | list of map | yes | Steps to load it |
| `spec.data.seed.run[].name` | string |  | Shown when the step runs or fails |
| `spec.data.seed.run[].exec` | map |  | Run a command in a container |
| `spec.data.seed.run[].exec.service` | string | yes | Service to run it in |
| `spec.data.seed.run[].exec.command` | list of string | yes | Program with arguments |
| `spec.data.seed.run[].copyTo` | map |  | Copy something into a container |
| `spec.data.seed.run[].copyTo.service` | string | yes | Service to copy to |
| `spec.data.seed.run[].copyTo.from` | string | yes | Source on the host |
| `spec.data.seed.run[].copyTo.to` | string | yes | Path in the container |
| `spec.data.seed.run[].http` | map |  | Send a request |
| `spec.data.seed.run[].http.service` | string | yes | Service to ask |
| `spec.data.seed.run[].http.port` | string | yes | Name of the port |
| `spec.data.seed.run[].http.method` | `GET`, `HEAD`, `POST`, `PUT`, `PATCH`, `DELETE` | `"GET"` | Method of the request |
| `spec.data.seed.run[].http.path` | string | `"/"` | Path with query |
| `spec.data.seed.run[].http.headers` | map of string |  | Headers of the request |
| `spec.data.seed.run[].http.body` | string |  | Content of the request |
| `spec.data.seed.run[].http.expectStatus` | integer (100 to 599) | `200` | Status that counts as success |
| `spec.data.seed.run[].wait` | string |  | Wait for this long, such as 2s |
| `spec.data.snapshot` | map |  | How to save and restore the data |
| `spec.data.snapshot.strategy` | `volume`, `exec` | yes | Copy the volumes, or let commands write and read the data |
| `spec.data.snapshot.dump` | map |  | Command that writes the data |
| `spec.data.snapshot.dump.service` | string | yes | Service to run it in |
| `spec.data.snapshot.dump.command` | list of string | yes | Program with arguments |
| `spec.data.snapshot.dump.stdoutTo` | string | yes | File in the snapshot that gets the output |
| `spec.data.snapshot.restore` | map |  | Command that reads the data |
| `spec.data.snapshot.restore.service` | string | yes | Service to run it in |
| `spec.data.snapshot.restore.command` | list of string | yes | Program with arguments |
| `spec.data.snapshot.restore.stdinFrom` | string | yes | File in the snapshot that is the input |
| `spec.data.compatibility` | string |  | Data with another value cannot be used, for example after a new major version |

## `spec.hooks`

| Field | Value | Default or required | Meaning |
| --- | --- | --- | --- |
| `spec.hooks` | map |  | Steps around the life of the asset |
| `spec.hooks.postStart` | list of map |  | After it became ready |
| `spec.hooks.postStart[].name` | string |  | Shown when the step runs or fails |
| `spec.hooks.postStart[].exec` | map |  | Run a command in a container |
| `spec.hooks.postStart[].exec.service` | string | yes | Service to run it in |
| `spec.hooks.postStart[].exec.command` | list of string | yes | Program with arguments |
| `spec.hooks.postStart[].copyTo` | map |  | Copy something into a container |
| `spec.hooks.postStart[].copyTo.service` | string | yes | Service to copy to |
| `spec.hooks.postStart[].copyTo.from` | string | yes | Source on the host |
| `spec.hooks.postStart[].copyTo.to` | string | yes | Path in the container |
| `spec.hooks.postStart[].http` | map |  | Send a request |
| `spec.hooks.postStart[].http.service` | string | yes | Service to ask |
| `spec.hooks.postStart[].http.port` | string | yes | Name of the port |
| `spec.hooks.postStart[].http.method` | `GET`, `HEAD`, `POST`, `PUT`, `PATCH`, `DELETE` | `"GET"` | Method of the request |
| `spec.hooks.postStart[].http.path` | string | `"/"` | Path with query |
| `spec.hooks.postStart[].http.headers` | map of string |  | Headers of the request |
| `spec.hooks.postStart[].http.body` | string |  | Content of the request |
| `spec.hooks.postStart[].http.expectStatus` | integer (100 to 599) | `200` | Status that counts as success |
| `spec.hooks.postStart[].wait` | string |  | Wait for this long, such as 2s |
| `spec.hooks.preStop` | list of map |  | Before it is stopped |
| `spec.hooks.preStop[].name` | string |  | Shown when the step runs or fails |
| `spec.hooks.preStop[].exec` | map |  | Run a command in a container |
| `spec.hooks.preStop[].exec.service` | string | yes | Service to run it in |
| `spec.hooks.preStop[].exec.command` | list of string | yes | Program with arguments |
| `spec.hooks.preStop[].copyTo` | map |  | Copy something into a container |
| `spec.hooks.preStop[].copyTo.service` | string | yes | Service to copy to |
| `spec.hooks.preStop[].copyTo.from` | string | yes | Source on the host |
| `spec.hooks.preStop[].copyTo.to` | string | yes | Path in the container |
| `spec.hooks.preStop[].http` | map |  | Send a request |
| `spec.hooks.preStop[].http.service` | string | yes | Service to ask |
| `spec.hooks.preStop[].http.port` | string | yes | Name of the port |
| `spec.hooks.preStop[].http.method` | `GET`, `HEAD`, `POST`, `PUT`, `PATCH`, `DELETE` | `"GET"` | Method of the request |
| `spec.hooks.preStop[].http.path` | string | `"/"` | Path with query |
| `spec.hooks.preStop[].http.headers` | map of string |  | Headers of the request |
| `spec.hooks.preStop[].http.body` | string |  | Content of the request |
| `spec.hooks.preStop[].http.expectStatus` | integer (100 to 599) | `200` | Status that counts as success |
| `spec.hooks.preStop[].wait` | string |  | Wait for this long, such as 2s |

## `spec.generator`

| Field | Value | Default or required | Meaning |
| --- | --- | --- | --- |
| `spec.generator` | string or null |  | Program of the asset that makes files; users have to approve it |

## Parameter

| Field | Value | Default or required | Meaning |
| --- | --- | --- | --- |
| `type` | `string`, `integer`, `number`, `boolean`, `array`, `object` or list of `string`, `integer`, `number`, `boolean`, `array`, `object` | yes | Kind of value |
| `default` | any value |  | Value when the user sets none |
| `enum` | list of any value |  | All allowed values |
| `items` | any value |  | Schema of the items of an array |
| `properties` | map of [Parameter](#parameter) |  | Schemas of the fields of an object |
| `description` | string |  | One sentence for lamctl info |
| `minimum` | number |  | Smallest number |
| `maximum` | number |  | Largest number |
| `pattern` | string |  | Regular expression a text has to match |
| `required` | boolean |  | The user has to set it |
| `secret` | boolean |  | Hide the value wherever lamctl shows it |
