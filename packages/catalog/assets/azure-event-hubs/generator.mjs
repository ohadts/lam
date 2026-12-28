/** Turns the parameters into the Config.json the emulator reads when it starts. */
export default function generate({ params }) {
  const hubs = params.hubs.map((item) =>
    typeof item === "string" ? { name: item, partitions: 1, consumerGroups: [] } : item,
  );
  if (hubs.length < 1 || hubs.length > 10) {
    throw new Error("the emulator needs between 1 and 10 event hubs");
  }
  const names = hubs.map(({ name }) => name.toLowerCase());
  const repeated = names.find((name, index) => names.indexOf(name) !== index);
  if (repeated !== undefined) throw new Error(`the event hub ${repeated} is declared twice`);
  const reserved = hubs.find(({ consumerGroups }) => consumerGroups.length > 20);
  if (reserved) throw new Error(`${reserved.name} has more than 20 consumer groups`);

  const config = {
    UserConfig: {
      NamespaceConfig: [
        {
          Type: "EventHub",
          // The emulator accepts no other name.
          Name: "emulatorNs1",
          Entities: hubs.map((hub) => ({
            Name: hub.name,
            PartitionCount: hub.partitions,
            // An empty list is not allowed; without one there is only $Default.
            ...(hub.consumerGroups.length > 0
              ? { ConsumerGroups: hub.consumerGroups.map((name) => ({ Name: name })) }
              : {}),
          })),
        },
      ],
      LoggingConfig: { Type: "Console" },
    },
  };
  return { files: [{ path: "Config.json", content: `${JSON.stringify(config, null, 2)}\n` }] };
}
