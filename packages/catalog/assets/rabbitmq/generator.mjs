/** Turns the parameters into the definitions RabbitMQ imports whenever it starts. */
export default function generate({ params }) {
  const { user, password, vhost, queues, exchanges, bindings } = params;
  const named = (item) =>
    typeof item === "string" ? { name: item, durable: true, arguments: {} } : item;

  const definitions = {
    users: [{ name: user, password, tags: ["administrator"] }],
    vhosts: [{ name: vhost }],
    permissions: [{ user, vhost, configure: ".*", write: ".*", read: ".*" }],
    queues: queues.map(named).map((queue) => ({
      name: queue.name,
      vhost,
      durable: queue.durable,
      auto_delete: false,
      arguments: queue.arguments,
    })),
    exchanges: exchanges.map(named).map((exchange) => ({
      name: exchange.name,
      vhost,
      type: exchange.type ?? "direct",
      durable: exchange.durable,
      auto_delete: false,
      internal: false,
      arguments: exchange.arguments,
    })),
    bindings: bindings.map((binding) => ({
      source: binding.source,
      vhost,
      destination: binding.destination,
      destination_type: binding.destinationType,
      routing_key: binding.routingKey,
      arguments: binding.arguments,
    })),
  };
  return { files: [{ path: "definitions.json", content: JSON.stringify(definitions, null, 2) }] };
}
