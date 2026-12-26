# lamctl

lamctl starts everything a project needs on your own computer: databases, caches, message brokers,
stand-ins for cloud services and for the APIs of others. Your application gets the addresses and
credentials as variables. Afterwards all of it works without internet.

```bash
lamctl init --interactive
lamctl up
lamctl run -- npm start
```

## Start here

- [Getting started](getting-started.md): from an empty folder to a running database
- [Concepts](concepts.md): instances, assets, the lock file, volumes, profiles
- [Troubleshooting](troubleshooting.md): what to do when something fails
- [Windows](windows.md): shells, line endings, ports and WSL

## Guides

- [Using lamctl with Spring Boot](spring-boot.md)
- [Mocking third-party APIs](mocks.md): record once, replay offline
- [Working offline](offline.md): prepare a project, bundles, `lamctl doctor`
- [Azure locally](azure.md): Storage, Service Bus, Event Hubs and Cosmos DB
- [Writing assets and sharing them](custom-assets.md): your own assets, team registries

## Reference

- [Command line](cli.md), and [all commands with their flags](reference/commands.md)
- [File formats](files.md), and all fields of [lam.yaml](reference/lam-yaml.md) and of
  [asset manifests](reference/asset-manifest.md)
- [Built-in assets](assets/index.md)
- [Error codes](errors.md)
