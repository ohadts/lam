# lamctl — Local Assets Manager

`npm` for the infrastructure your project depends on. Declare databases, caches, message brokers, cloud
emulators and third-party APIs in `lam.yaml`. lamctl runs them in Docker, tells your application where they
are, fills them with data, and works without a network once everything is downloaded.

```sh
npm install --global lamctl

lamctl init
lamctl install postgres redis
lamctl install http-mock --as payments-api
lamctl up
lamctl run -- npm start        # your application, with the addresses in its environment
```

You need Node.js 20.19 or later, and Docker with Compose 2.

- [Website](https://ohadts.github.io/lam/)
- [Getting started](https://github.com/ohadts/lam/blob/main/docs/getting-started.md)
- [Commands](https://github.com/ohadts/lam/blob/main/docs/cli.md)
- [Built-in assets](https://github.com/ohadts/lam/blob/main/docs/assets/index.md)
- [Where it runs](https://github.com/ohadts/lam/blob/main/docs/support-matrix.md)

Your project's names, addresses and data stay on your computer: lamctl has no telemetry. Licensed under
Apache-2.0. The images it starts have licences of their own; lamctl asks where one has to be accepted.
