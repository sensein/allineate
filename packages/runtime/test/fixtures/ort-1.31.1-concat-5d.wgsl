const workgroup_size_x: u32 = 64;
const workgroup_size_y: u32 = 1;
const workgroup_size_z: u32 = 1;
@group(0) @binding(0) var<storage, read> input_0: array<vec4<f32>>;
@group(0) @binding(1) var<storage, read> input_1: array<vec4<f32>>;
@group(0) @binding(2) var<storage, read_write> output: array<vec4<f32>>;
struct Uniforms {
  input_0_shape: array<vec4<u32>, 2>,
  input_0_stride: vec4<u32>,
  input_1_shape: array<vec4<u32>, 2>,
  input_1_stride: vec4<u32>,
  output_shape: array<vec4<u32>, 2>,
  output_stride: vec4<u32>,
  offsets: vec2<u32>,
  sizes_in_concat_axis: vec2<u32>,
  output_size: u32
};
@group(0) @binding(3) var<uniform> uniforms: Uniforms;

alias input_0_indices_t = array<u32, 5>;
fn o2i_input_0(offset : u32)->input_0_indices_t {
  var indices: input_0_indices_t;
  var current = offset;
  indices[0] = current / uniforms.input_0_stride[0];
  current = current % uniforms.input_0_stride[0];
  indices[1] = current / uniforms.input_0_stride[1];
  current = current % uniforms.input_0_stride[1];
  indices[2] = current / uniforms.input_0_stride[2];
  current = current % uniforms.input_0_stride[2];
  indices[3] = current / uniforms.input_0_stride[3];
  current = current % uniforms.input_0_stride[3];
  indices[4] = current;
  return indices;
}
alias input_1_indices_t = array<u32, 5>;
fn o2i_input_1(offset : u32)->input_1_indices_t {
  var indices: input_1_indices_t;
  var current = offset;
  indices[0] = current / uniforms.input_1_stride[0];
  current = current % uniforms.input_1_stride[0];
  indices[1] = current / uniforms.input_1_stride[1];
  current = current % uniforms.input_1_stride[1];
  indices[2] = current / uniforms.input_1_stride[2];
  current = current % uniforms.input_1_stride[2];
  indices[3] = current / uniforms.input_1_stride[3];
  current = current % uniforms.input_1_stride[3];
  indices[4] = current;
  return indices;
}
alias output_indices_t = array<u32, 5>;
fn i2o_output(indices : output_indices_t)->u32 {
  return indices[0] * uniforms.output_stride[0] + indices[1] * uniforms.output_stride[1] + indices[2] * uniforms.output_stride[2] + indices[3] * uniforms.output_stride[3] + indices[4];
}
fn set_output_by_indices(indices: output_indices_t, value: vec4<f32>) {
  output[i2o_output(indices)]=value;
}

fn calculate_input_index(global_idx: u32) -> u32 {
  for (var i = 1u; i < 2; i = i + 1u) {
    if (global_idx < uniforms.offsets[i]) {
      return i - 1;
    }
  }
  return 1;
}
fn assign_output_data(global_idx: u32, input_index: u32) {
  if (input_index == 0u) {
     var output_indices = o2i_input_0(global_idx - uniforms.offsets[input_index]);
     output_indices[1] += uniforms.sizes_in_concat_axis[0];
     set_output_by_indices(output_indices, input_0[global_idx - uniforms.offsets[input_index]]);
  } else {
     var output_indices = o2i_input_1(global_idx - uniforms.offsets[input_index]);
     output_indices[1] += uniforms.sizes_in_concat_axis[1];
     set_output_by_indices(output_indices, input_1[global_idx - uniforms.offsets[input_index]]);
  }
}
@compute @workgroup_size(workgroup_size_x, workgroup_size_y, workgroup_size_z)
fn main(@builtin(global_invocation_id) global_id : vec3<u32>,
        @builtin(workgroup_id) workgroup_id : vec3<u32>,
        @builtin(local_invocation_index) local_idx : u32,
        @builtin(local_invocation_id) local_id : vec3<u32>,
        @builtin(num_workgroups) num_workgroups : vec3<u32>) {
  let workgroup_idx = workgroup_id.z * num_workgroups[0] * num_workgroups[1] + workgroup_id.y * num_workgroups[0] + workgroup_id.x;
  let global_idx = workgroup_idx * (workgroup_size_x * workgroup_size_y * workgroup_size_z) + local_idx;
  if (global_idx >= uniforms.output_size) { return; }
let input_index = calculate_input_index(global_idx);
assign_output_data(global_idx, input_index);

}
