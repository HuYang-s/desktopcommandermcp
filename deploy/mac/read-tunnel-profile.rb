# Read the credential account from the same YAML structure the client uses.
require 'yaml'

def reject_ambiguous_keys(node)
  if node.is_a?(Psych::Nodes::Mapping)
    keys = node.children.each_slice(2).map do |key, _|
      raise ArgumentError unless key.is_a?(Psych::Nodes::Scalar) && key.value != '<<'
      key.value
    end
    raise ArgumentError unless keys.uniq.size == keys.size
  end
  (node.children || []).each { |child| reject_ambiguous_keys(child) }
end

begin
  raw = File.binread(ARGV.fetch(0), 1024 * 1024 + 1)
  raise ArgumentError if raw.bytesize > 1024 * 1024
  tree = Psych.parse_stream(raw)
  raise ArgumentError unless tree.children.size == 1
  reject_ambiguous_keys(tree)
  profile = YAML.safe_load(raw, aliases: false)
  raise ArgumentError unless profile.is_a?(Hash) && profile['config_version'] == 1
  control = profile.fetch('control_plane')
  id = control.fetch('tunnel_id')
  raise ArgumentError unless id.is_a?(String) && id.match?(/\Atunnel_[A-Za-z0-9_-]{1,128}\z/)
  if ARGV[1] == '--launch'
    raise ArgumentError unless control.fetch('base_url') == 'https://api.openai.com'
    raise ArgumentError unless control.fetch('api_key') == 'env:CONTROL_PLANE_API_KEY'
    raise ArgumentError unless control.fetch('url_path', '') == ''
    health = profile.fetch('health')
    raise ArgumentError unless health.fetch('listen_addr').is_a?(String) && health.fetch('listen_addr').match?(/\A127\.0\.0\.1:[0-9]{1,5}\z/)
    raise ArgumentError unless health.fetch('listen_addr').split(':').last.to_i <= 65535
    raise ArgumentError unless health.fetch('unix_socket', '').to_s.empty?
    raise ArgumentError if profile.fetch('allow_remote_ui', false) != false
    raise ArgumentError if profile.fetch('admin_ui', {}).fetch('allow_remote_ui', false) != false
    raise ArgumentError if profile.fetch('log', {}).fetch('http_raw_unsafe', false) != false
    mcp = profile.fetch('mcp')
    commands = mcp.fetch('commands')
    raise ArgumentError unless commands.is_a?(Array) && commands.size == 1
    command = commands.first
    raise ArgumentError unless command.fetch('channel') == 'main' && command.fetch('command').is_a?(String) && !command.fetch('command').strip.empty?
    raise ArgumentError unless mcp.fetch('server_urls', []).empty?
  end
  puts id
rescue StandardError
  warn 'Invalid or ambiguous tunnel profile. Check the YAML structure, tunnel ID, and local launch settings.'
  exit 1
end
