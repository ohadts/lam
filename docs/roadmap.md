# Roadmap

What may come after 1.0. Nothing here is promised, and the order is not fixed.

| Topic                     | Idea                                                                                                                                                                                                     |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| More assets               | LocalStack for AWS (S3, SQS, SNS, DynamoDB), Elasticsearch and OpenSearch, Temporal, SQL Server, Oracle Free, NATS, Ollama, stand-ins for Azure Key Vault and App Configuration, mocks for gRPC and SOAP |
| Hosted registry           | A place to publish and find assets, next to Git repositories and npm. The sources of registries are already behind one interface (ADR-012).                                                              |
| The application itself    | Optionally run the application in a container of the project, with the addresses containers use (ADR-004)                                                                                                |
| Podman                    | A second runtime behind the same interface. Today Podman is untested.                                                                                                                                    |
| One file without Node.js  | A standalone program for computers where Node.js is not installed                                                                                                                                        |
| Notice about new versions | Off unless switched on, because LAM makes no request that nobody asked for                                                                                                                               |
| More seeds in imports     | Turn `docker-entrypoint-initdb.d` folders of Compose files into `seed:` entries                                                                                                                          |

Ideas and problems are welcome as issues of the repository.
