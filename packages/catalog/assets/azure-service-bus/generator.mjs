/** Turns the parameters into the Config.json the emulator reads when it starts. */
export default function generate({ params }) {
  const named = (item, defaults) => (typeof item === "string" ? { name: item, ...defaults } : item);
  const delivery = {
    maxDeliveryCount: 3,
    lockDuration: "PT1M",
    timeToLive: "PT1H",
    deadLetterOnExpiration: false,
    requiresSession: false,
    forwardTo: "",
    forwardDeadLettersTo: "",
  };
  const deliveryProperties = (item) => ({
    DeadLetteringOnMessageExpiration: item.deadLetterOnExpiration,
    DefaultMessageTimeToLive: item.timeToLive,
    LockDuration: item.lockDuration,
    MaxDeliveryCount: item.maxDeliveryCount,
    ForwardDeadLetteredMessagesTo: item.forwardDeadLettersTo,
    ForwardTo: item.forwardTo,
    RequiresSession: item.requiresSession,
  });

  const rule = ({ name, sql, correlation, action }) => {
    if ((sql === undefined) === (correlation === undefined)) {
      throw new Error(`rule ${name} needs either sql or correlation`);
    }
    return {
      Name: name,
      Properties: {
        ...(sql === undefined
          ? { FilterType: "Correlation", CorrelationFilter: correlation }
          : { FilterType: "Sql", SqlFilter: { SqlExpression: sql } }),
        ...(action === undefined ? {} : { Action: { SqlExpression: action } }),
      },
    };
  };

  const queues = params.queues.map((item) =>
    named(item, { ...delivery, duplicateDetection: false }),
  );
  const topics = params.topics.map((item) =>
    named(item, { timeToLive: "PT1H", duplicateDetection: false, subscriptions: [] }),
  );
  if (queues.length + topics.length > 50) {
    throw new Error("the emulator supports at most 50 queues and topics together");
  }
  const names = [...queues, ...topics].map(({ name }) => name.toLowerCase());
  const repeated = names.find((name, index) => names.indexOf(name) !== index);
  if (repeated !== undefined) throw new Error(`the name ${repeated} is used twice`);

  const config = {
    UserConfig: {
      Namespaces: [
        {
          // The emulator accepts no other name.
          Name: "sbemulatorns",
          Queues: queues.map((queue) => ({
            Name: queue.name,
            Properties: {
              ...deliveryProperties(queue),
              DuplicateDetectionHistoryTimeWindow: "PT20S",
              RequiresDuplicateDetection: queue.duplicateDetection,
            },
          })),
          Topics: topics.map((topic) => ({
            Name: topic.name,
            Properties: {
              DefaultMessageTimeToLive: topic.timeToLive,
              DuplicateDetectionHistoryTimeWindow: "PT20S",
              RequiresDuplicateDetection: topic.duplicateDetection,
            },
            Subscriptions: topic.subscriptions
              .map((item) => named(item, { ...delivery, rules: [] }))
              .map((subscription) => ({
                Name: subscription.name,
                Properties: deliveryProperties(subscription),
                Rules: subscription.rules.map(rule),
              })),
          })),
        },
      ],
      Logging: { Type: "Console" },
    },
  };
  return { files: [{ path: "Config.json", content: `${JSON.stringify(config, null, 2)}\n` }] };
}
