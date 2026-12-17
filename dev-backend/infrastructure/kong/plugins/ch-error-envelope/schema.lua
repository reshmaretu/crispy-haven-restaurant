local typedefs = require "kong.db.schema.typedefs"

return {
  name = "ch-error-envelope",
  fields = {
    { consumer = typedefs.no_consumer },
    { protocols = typedefs.protocols_http },
    {
      config = {
        type = "record",
        fields = {},
      },
    },
  },
}
