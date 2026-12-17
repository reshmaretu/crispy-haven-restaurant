local cjson = require "cjson.safe"

local Handler = {
  VERSION = "1.0.0",
  PRIORITY = 1,
}

local MAX_BODY_SIZE = 8192
local AUTHENTICATION_ERROR =
  '{"error":{"code":"AUTHENTICATION_REQUIRED","message":"Please sign in again."}}'

function Handler:header_filter()
  if kong.response.get_status() == 401 and kong.response.get_source() == "exit" then
    ngx.ctx.ch_error_envelope = true
    ngx.ctx.ch_error_chunks = {}
    ngx.ctx.ch_error_size = 0
    kong.response.clear_header("Content-Length")
  end
end

function Handler:body_filter()
  local context = ngx.ctx
  if not context.ch_error_envelope or context.ch_error_passthrough then
    return
  end

  local chunk = ngx.arg[1]
  local is_last = ngx.arg[2]
  if chunk and #chunk > 0 then
    context.ch_error_size = context.ch_error_size + #chunk
    if context.ch_error_size > MAX_BODY_SIZE then
      ngx.arg[1] = table.concat(context.ch_error_chunks) .. chunk
      context.ch_error_passthrough = true
      return
    end
    context.ch_error_chunks[#context.ch_error_chunks + 1] = chunk
  end

  if not is_last then
    ngx.arg[1] = nil
    return
  end

  local body = table.concat(context.ch_error_chunks)
  local decoded = cjson.decode(body)
  if
    type(decoded) == "table"
    and decoded.error == nil
    and (
      decoded.message == "Unauthorized"
      or decoded.message == "Bad token; invalid JSON"
    )
  then
    ngx.arg[1] = AUTHENTICATION_ERROR
  else
    ngx.arg[1] = body
  end
  ngx.arg[2] = true
end

return Handler
