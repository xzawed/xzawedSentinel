namespace Sentinel.Desktop.Core;

/// <summary>One input field derived from a capability's JSON Schema property.
/// <see cref="Text"/> is TwoWay-bound for string/integer/number, <see cref="Bool"/> for boolean.</summary>
public sealed class SchemaFormField : ViewModelBase
{
    private string _text = "";
    private bool _bool;

    public required string Name { get; init; }
    public required string Type { get; init; }
    public bool Required { get; init; }
    public string? Description { get; init; }

    public string Text
    {
        get => _text;
        set => SetProperty(ref _text, value);
    }

    public bool Bool
    {
        get => _bool;
        set => SetProperty(ref _bool, value);
    }

    public bool IsBool => Type == "boolean";
    public bool IsText => !IsBool;
}
